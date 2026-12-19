// Notification Center — N2 attendance late-arrival sweep.
//
// Each case plants a schedule + attendance state + tenant tz, invokes the
// cron handler directly (bypasses cron auth), and asserts what the
// dispatcher wrote.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import { withTenant } from "@/lib/db";
import { getAdminDb } from "@/lib/admin/db";
import {
  attendanceEvents,
  attendanceSettings,
  employeeSchedules,
  leaveRequests,
  notifications,
  tenantMembers,
  tenants,
} from "@/lib/db/schema";
import { runAttendanceLateSweep } from "@/app/api/cron/attendance-late-sweep/route";
import {
  addStaff,
  seedPayrollTenant,
  type PayrollTenantSeed,
} from "./payroll-fixtures";

/** Call the sweep's pure function directly — bypasses the cron rate limit
 *  that's keyed on IP and would otherwise cap this test file at 6 calls/hour. */
async function callLateSweep() {
  return runAttendanceLateSweep();
}

async function countLateNotifications(tenantId: string, ownerId: string): Promise<number> {
  const [row] = await withTenant(tenantId, (tx) =>
    tx
      .select({ c: sql<number>`count(*)::int` })
      .from(notifications)
      .where(
        and(
          eq(notifications.tenantId, tenantId),
          eq(notifications.userId, ownerId),
          sql`${notifications.link} like '%late=1%'`,
        ),
      ),
  );
  return Number(row?.c ?? 0);
}

async function clearLateNotifications(tenantId: string): Promise<void> {
  await withTenant(tenantId, (tx) =>
    tx
      .delete(notifications)
      .where(
        and(
          eq(notifications.tenantId, tenantId),
          sql`${notifications.link} like '%late=1%'`,
        ),
      ),
  );
}

async function setTenantTimezone(tenantId: string, tz: string): Promise<void> {
  await getAdminDb().update(tenants).set({ timezone: tz }).where(eq(tenants.id, tenantId));
}

async function putSchedule(
  seed: PayrollTenantSeed,
  userId: string,
  shiftStart: string,
  args: { workDays?: number; graceMinutes?: number; enabled?: boolean; shiftEnd?: string } = {},
): Promise<void> {
  await withTenant(seed.tenantId, (tx) =>
    tx
      .delete(employeeSchedules)
      .where(
        and(
          eq(employeeSchedules.tenantId, seed.tenantId),
          eq(employeeSchedules.userId, userId),
        ),
      ),
  );
  await withTenant(seed.tenantId, (tx) =>
    tx.insert(employeeSchedules).values({
      tenantId: seed.tenantId,
      userId,
      shiftStart,
      // Default: two hours from now, so a shift that started minutes ago is
      // still running whatever the wall clock (the sweep skips ended shifts).
      shiftEnd: args.shiftEnd ?? nowUtcHHMM(120),
      workDays: args.workDays ?? 127, // every day on by default for the test
      graceMinutes: args.graceMinutes ?? 0,
      enabled: args.enabled ?? true,
    }),
  );
}

async function ensureAttendanceSettings(seed: PayrollTenantSeed, grace: number): Promise<void> {
  const [row] = await withTenant(seed.tenantId, (tx) =>
    tx
      .select({ tenantId: attendanceSettings.tenantId })
      .from(attendanceSettings)
      .where(eq(attendanceSettings.tenantId, seed.tenantId))
      .limit(1),
  );
  if (row) {
    await withTenant(seed.tenantId, (tx) =>
      tx
        .update(attendanceSettings)
        .set({ graceMinutesLate: grace })
        .where(eq(attendanceSettings.tenantId, seed.tenantId)),
    );
  } else {
    await withTenant(seed.tenantId, (tx) =>
      tx.insert(attendanceSettings).values({
        tenantId: seed.tenantId,
        graceMinutesLate: grace,
      }),
    );
  }
}

async function recordCheckIn(seed: PayrollTenantSeed, userId: string, at: Date): Promise<void> {
  await withTenant(seed.tenantId, (tx) =>
    tx.insert(attendanceEvents).values({
      tenantId: seed.tenantId,
      employeeId: userId,
      type: "check_in",
      occurredAt: at,
      source: "manual",
      recordedByUserId: userId,
    }),
  );
}

let A: PayrollTenantSeed;
let B: PayrollTenantSeed;
let staffUserA: string;

beforeAll(async () => {
  A = await seedPayrollTenant("nc-late-a");
  B = await seedPayrollTenant("nc-late-b");
  staffUserA = await addStaff(A.tenantId, { name: "Hussein" });
  await ensureAttendanceSettings(A, 0);
});

afterAll(async () => {
  await A.cleanup();
  await B.cleanup();
});

/** Current UTC hour + minute as "HH:MM". Useful for building shift times
 *  that the sweep sees as "already past the threshold". */
function nowUtcHHMM(offsetMin = 0): string {
  const d = new Date(Date.now() + offsetMin * 60 * 1000);
  return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}:00`;
}

describe("attendance.late sweep", () => {
  it("disabled schedule → no fanout", async () => {
    await clearLateNotifications(A.tenantId);
    await setTenantTimezone(A.tenantId, "UTC");
    // Schedule says shift already started 1h ago with 0 grace, BUT enabled=false
    await putSchedule(A, staffUserA, nowUtcHHMM(-60), { enabled: false });
    await callLateSweep();
    expect(await countLateNotifications(A.tenantId, A.ownerId)).toBe(0);
  });

  it("non-workday → skip (no fanout)", async () => {
    await clearLateNotifications(A.tenantId);
    await setTenantTimezone(A.tenantId, "UTC");
    const now = new Date();
    const todayDow = now.getUTCDay(); // 0..6
    const workMaskWithoutToday = 127 & ~(1 << todayDow);
    await putSchedule(A, staffUserA, nowUtcHHMM(-60), {
      workDays: workMaskWithoutToday,
      graceMinutes: 0,
    });
    await callLateSweep();
    expect(await countLateNotifications(A.tenantId, A.ownerId)).toBe(0);
  });

  it("approved leave covering today → skip", async () => {
    await clearLateNotifications(A.tenantId);
    await setTenantTimezone(A.tenantId, "UTC");
    await putSchedule(A, staffUserA, nowUtcHHMM(-60), { graceMinutes: 0 });
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    const tomorrow = new Date(today.getTime() + 24 * 60 * 60 * 1000);
    await withTenant(A.tenantId, (tx) =>
      tx.insert(leaveRequests).values({
        tenantId: A.tenantId,
        branchId: A.branchId,
        userId: staffUserA,
        startDate: today,
        endDate: tomorrow,
        status: "approved",
        kind: "paid",
      }),
    );
    try {
      await callLateSweep();
      expect(await countLateNotifications(A.tenantId, A.ownerId)).toBe(0);
    } finally {
      await withTenant(A.tenantId, (tx) =>
        tx
          .delete(leaveRequests)
          .where(
            and(eq(leaveRequests.tenantId, A.tenantId), eq(leaveRequests.userId, staffUserA)),
          ),
      );
    }
  });

  it("grace not yet expired → not late (no fanout)", async () => {
    await clearLateNotifications(A.tenantId);
    await setTenantTimezone(A.tenantId, "UTC");
    // Shift starts in 10 min, grace 30 → threshold is 40 min from now.
    await putSchedule(A, staffUserA, nowUtcHHMM(10), { graceMinutes: 30 });
    await callLateSweep();
    expect(await countLateNotifications(A.tenantId, A.ownerId)).toBe(0);
  });

  it("no check-in + grace expired → fires attendance.late", async () => {
    await clearLateNotifications(A.tenantId);
    await setTenantTimezone(A.tenantId, "UTC");
    // Shift started 30 min ago; grace 0 → late by 30 min.
    await putSchedule(A, staffUserA, nowUtcHHMM(-30), { graceMinutes: 0 });
    await callLateSweep();
    expect(await countLateNotifications(A.tenantId, A.ownerId)).toBeGreaterThan(0);
  });

  it("shift already over → no late alert (field report 2026-12-19)", async () => {
    await clearLateNotifications(A.tenantId);
    await setTenantTimezone(A.tenantId, "UTC");
    const start = nowUtcHHMM(-180);
    const end = nowUtcHHMM(-5);
    // Only meaningful when the window does not wrap midnight.
    if (end > start) {
      await putSchedule(A, staffUserA, start, { graceMinutes: 0, shiftEnd: end });
      await callLateSweep();
      expect(await countLateNotifications(A.tenantId, A.ownerId)).toBe(0);
    }
    // Restore the running-shift state the dedupe test below relies on.
    await putSchedule(A, staffUserA, nowUtcHHMM(-30), { graceMinutes: 0 });
    await callLateSweep();
  });

  it("second sweep same day → deduped (no second row)", async () => {
    // State from previous test: schedule still late. Sweep should dedupe.
    const before = await countLateNotifications(A.tenantId, A.ownerId);
    await callLateSweep();
    const after = await countLateNotifications(A.tenantId, A.ownerId);
    expect(after).toBe(before);
  });

  it("on-time check-in → not late (no fanout)", async () => {
    await clearLateNotifications(A.tenantId);
    await setTenantTimezone(A.tenantId, "UTC");
    const now = new Date();
    // Shift started 60 min ago; employee checked in 10 min after (within grace of 30).
    await putSchedule(A, staffUserA, nowUtcHHMM(-60), { graceMinutes: 30 });
    const checkInAt = new Date(now.getTime() - 50 * 60 * 1000);
    await recordCheckIn(A, staffUserA, checkInAt);
    try {
      await callLateSweep();
      expect(await countLateNotifications(A.tenantId, A.ownerId)).toBe(0);
    } finally {
      await withTenant(A.tenantId, (tx) =>
        tx
          .delete(attendanceEvents)
          .where(
            and(
              eq(attendanceEvents.tenantId, A.tenantId),
              eq(attendanceEvents.employeeId, staffUserA),
            ),
          ),
      );
    }
  });

  it("late check-in (after threshold) → fires attendance.late", async () => {
    await clearLateNotifications(A.tenantId);
    await setTenantTimezone(A.tenantId, "UTC");
    const now = new Date();
    // Shift 60 min ago, grace 5 (threshold = shift_start + 5 min).
    // Checked in 40 min after shift → clearly past threshold.
    await putSchedule(A, staffUserA, nowUtcHHMM(-60), { graceMinutes: 5 });
    const checkInAt = new Date(now.getTime() - 20 * 60 * 1000); // 40 min after shift start
    await recordCheckIn(A, staffUserA, checkInAt);
    try {
      await callLateSweep();
      expect(await countLateNotifications(A.tenantId, A.ownerId)).toBeGreaterThan(0);
    } finally {
      await withTenant(A.tenantId, (tx) =>
        tx
          .delete(attendanceEvents)
          .where(
            and(
              eq(attendanceEvents.tenantId, A.tenantId),
              eq(attendanceEvents.employeeId, staffUserA),
            ),
          ),
      );
    }
  });

  it("cross-tenant: A's late doesn't fire in B", async () => {
    await clearLateNotifications(A.tenantId);
    await clearLateNotifications(B.tenantId);
    await setTenantTimezone(A.tenantId, "UTC");
    await setTenantTimezone(B.tenantId, "UTC");
    await putSchedule(A, staffUserA, nowUtcHHMM(-30), { graceMinutes: 0 });
    // B has no schedule rows; nothing should fire for B.
    await callLateSweep();
    expect(await countLateNotifications(B.tenantId, B.ownerId)).toBe(0);
  });
});

// Audit 2026-12 — the cron route passes the lease's held() as
// shouldContinue. Once ownership is lost the sweep must stop before the next
// tenant or employee, so a run that outlived its lease never overlaps a newer
// run. Kept in this file because the sweep scans every tenant: run from a
// parallel test file it would fire into this file's tenants.
describe("attendance.late sweep under a lost cron lease", () => {
  let L: PayrollTenantSeed;

  beforeAll(async () => {
    L = await seedPayrollTenant("nc-lease");
    await ensureAttendanceSettings(L, 0);
    await setTenantTimezone(L.tenantId, "UTC");
    for (let i = 0; i < 4; i++) {
      const staff = await addStaff(L.tenantId, { name: `Lease Staff ${i}` });
      // 00:00 with 0 grace, every day, no check-in → late at any time of day
      // (avoids the midnight wrap that "now − 60 min" has).
      await putSchedule(L, staff, "00:00:00");
    }
  });

  afterAll(async () => {
    await L.cleanup();
  });

  /** shouldContinue that answers true K times, then false; counts every call. */
  function lease(allowed: number) {
    let calls = 0;
    return {
      shouldContinue: () => ++calls <= allowed,
      calls: () => calls,
    };
  }
  const units = (r: Awaited<ReturnType<typeof callLateSweep>>) =>
    r.fired + r.notLate + r.skipped + r.deduped + r.failed;

  it("lost at the start → processes nothing and stops", async () => {
    const l = lease(0);
    const r = await runAttendanceLateSweep({ shouldContinue: l.shouldContinue });
    expect(r.stoppedEarly).toBe(true);
    expect(units(r)).toBe(0);
    expect(l.calls()).toBe(1); // never asked again after the first "no"
  });

  it("lost mid-run → stops at once: no further tenant or employee is processed", async () => {
    const K = 3;
    const l = lease(K);
    const r = await runAttendanceLateSweep({ shouldContinue: l.shouldContinue });
    expect(r.stoppedEarly).toBe(true);
    // Every tenant and employee is preceded by one shouldContinue() call, so
    // exactly K+1 calls means nothing ran after ownership was lost.
    expect(l.calls()).toBe(K + 1);
    expect(units(r)).toBeLessThanOrEqual(K);
  });

  it("lease held throughout → full run, not marked stopped early, this tenant's 4 late staff handled", async () => {
    await clearLateNotifications(L.tenantId);
    const r = await runAttendanceLateSweep({ shouldContinue: () => true });
    expect(r.stoppedEarly).toBeUndefined();
    expect(await countLateNotifications(L.tenantId, L.ownerId)).toBe(4);
  });
});
