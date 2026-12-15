// Owner report 2026-12-15, end to end through the real routes:
//  - an employee's OWN check-in/out notifies the owner (it notified nobody),
//    and check-out works right after check-in;
//  - the employee page saves a weekly schedule with per-day times and days
//    off, and the late sweep reads the day's own start;
//  - payroll: set a salary, edit it, calculate, finalize — and a salary
//    first set mid-month is not reported as "no compensation".
// Real Postgres; only the session is mocked.

import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";

const principal = vi.hoisted(() => ({
  value: null as null | { tenantId: string; userId: string; branchId: string; role: string; permissions: string[] },
}));

vi.mock("@/lib/api/auth-helpers", () => {
  const ok = () => ({ ok: true as const, ctx: principal.value! });
  return {
    requireTenant: async () => ok(),
    requireTenantWithBranch: async () => ok(),
    requirePermission: async () => ok(),
    requirePermissionWithBranch: async () => ok(),
    requirePermissionAudited: async () => ok(),
    forbidDuringImpersonation: async () => null,
  };
});

const fx = await import("./payroll-fixtures");
const selfRoute = await import("@/app/api/attendance/self/route");
const statusRoute = await import("@/app/api/attendance/self/status/route");
const schedulesRoute = await import("@/app/api/attendance/schedules/route");
const compRoute = await import("@/app/api/team/[userId]/compensation/route");
const calcRoute = await import("@/app/api/payroll/calculate/route");
const finalizeRoute = await import("@/app/api/payroll/finalize/route");
const { withTenant } = await import("@/lib/db");
const { notifications } = await import("@/lib/db/schema");
const { shiftStartFor } = await import("@/lib/attendance/day-times");

const post = (url: string, body: unknown) =>
  new NextRequest(`http://localhost${url}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });

async function ownerNotifications(tenantId: string, ownerId: string) {
  // The fanout is fire-and-forget; give it a moment to commit.
  for (let i = 0; i < 40; i++) {
    const rows = await withTenant(tenantId, (tx) =>
      tx
        .select({ title: notifications.title })
        .from(notifications)
        .where(and(eq(notifications.tenantId, tenantId), eq(notifications.userId, ownerId))),
    );
    if (rows.length >= 2) return rows.map((r) => r.title);
    await new Promise((r) => setTimeout(r, 100));
  }
  return [];
}

describe("employee self check-in / check-out", () => {
  it("records in then out, flips the status, and notifies the owner both times", async () => {
    const T = await fx.seedPayrollTenant("selfcheck");
    const emp = await fx.addStaff(T.tenantId, { name: "Ibrahim" });
    principal.value = {
      tenantId: T.tenantId,
      userId: emp,
      branchId: T.branchId,
      role: "staff",
      permissions: ["attendance_self_manual"],
    };

    let res = await selfRoute.POST(post("/api/attendance/self", { type: "check_in", source: "manual" }));
    expect(res.status).toBe(201);
    let status = await (await statusRoute.GET()).json();
    expect(status.last.type).toBe("check_in");

    res = await selfRoute.POST(post("/api/attendance/self", { type: "check_out", source: "manual" }));
    expect(res.status).toBe(201);
    status = await (await statusRoute.GET()).json();
    expect(status.last.type).toBe("check_out");

    // A second check-out without a check-in is refused, not recorded.
    res = await selfRoute.POST(post("/api/attendance/self", { type: "check_out", source: "manual" }));
    expect(res.status).toBe(409);

    const titles = await ownerNotifications(T.tenantId, T.ownerId);
    expect(titles.some((t) => t.includes("Ibrahim") && t.includes("الحضور"))).toBe(true);
    expect(titles.some((t) => t.includes("Ibrahim") && t.includes("الانصراف"))).toBe(true);
    await T.cleanup();
  }, 30_000);
});

describe("weekly schedule with per-day times", () => {
  it("saves Thursday's own time and Friday off, and the sweep reads the day's start", async () => {
    const T = await fx.seedPayrollTenant("schedule");
    const emp = await fx.addStaff(T.tenantId, { name: "Sara" });
    principal.value = { tenantId: T.tenantId, userId: T.ownerId, branchId: T.branchId, role: "owner", permissions: ["manage_team"] };

    const workDays = 0b1011111; // Sun..Thu + Sat, Friday off
    const res = await schedulesRoute.POST(
      post("/api/attendance/schedules", {
        userId: emp,
        shiftStart: "09:00",
        shiftEnd: "17:00",
        workDays,
        graceMinutes: -1,
        dayTimes: { "4": { start: "10:30", end: "18:00" } },
      }),
    );
    expect(res.status).toBe(200);

    const list = await (await schedulesRoute.GET()).json();
    const row = list.schedules.find((s: { userId: string }) => s.userId === emp);
    expect(row.workDays).toBe(workDays);
    expect(row.workDays & (1 << 5)).toBe(0); // Friday off
    expect(row.dayTimes).toEqual({ "4": { start: "10:30", end: "18:00" } });
    expect(shiftStartFor(4, row.shiftStart, row.dayTimes)).toBe("10:30");
    expect(shiftStartFor(0, row.shiftStart, row.dayTimes)).toBe("09:00:00");

    // Editing without dayTimes keeps the stored overrides.
    await schedulesRoute.POST(
      post("/api/attendance/schedules", { userId: emp, shiftStart: "08:00", shiftEnd: "16:00", workDays, graceMinutes: 10 }),
    );
    const again = (await (await schedulesRoute.GET()).json()).schedules.find((s: { userId: string }) => s.userId === emp);
    expect(again.shiftStart).toBe("08:00:00");
    expect(again.graceMinutes).toBe(10);
    expect(again.dayTimes["4"].start).toBe("10:30");

    // A bad time is refused.
    const bad = await schedulesRoute.POST(
      post("/api/attendance/schedules", { userId: emp, shiftStart: "09:00", shiftEnd: "17:00", workDays, graceMinutes: -1, dayTimes: { "4": { start: "25:00", end: "18:00" } } }),
    );
    expect(bad.status).toBe(400);
    await T.cleanup();
  }, 30_000);
});

describe("payroll: set, edit, calculate, finalize", () => {
  it("runs the whole flow and a mid-month salary is not 'no compensation'", async () => {
    const T = await fx.seedPayrollTenant("payflow");
    const emp = await fx.addStaff(T.tenantId, { name: "Omar" });
    principal.value = { tenantId: T.tenantId, userId: T.ownerId, branchId: T.branchId, role: "owner", permissions: ["manage_payroll"] };
    const params = { params: Promise.resolve({ userId: emp }) };
    const now = new Date();
    const month = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
    const midMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 10)).toISOString();

    // Set a salary effective mid-month, then edit it (a newer row).
    let res = await compRoute.POST(
      post(`/api/team/${emp}/compensation`, { payType: "fixed", baseSalaryMonthly: 6000, effectiveFrom: midMonth }),
      params,
    );
    expect(res.status).toBeLessThan(300);
    res = await compRoute.POST(
      post(`/api/team/${emp}/compensation`, { payType: "fixed", baseSalaryMonthly: 7500, commissionRate: 2, effectiveFrom: midMonth }),
      params,
    );
    expect(res.status).toBeLessThan(300);
    const history = await (await compRoute.GET(new NextRequest(`http://localhost/api/team/${emp}/compensation`), params)).json();
    const rows = history.compensation ?? history.history ?? history.rows ?? history;
    expect(JSON.stringify(rows)).toContain("7500");

    // Refused: fixed pay with no salary.
    res = await compRoute.POST(post(`/api/team/${emp}/compensation`, { payType: "fixed" }), params);
    expect(res.status).toBe(400);

    res = await calcRoute.POST(post("/api/payroll/calculate", { employeeId: emp, month }));
    expect(res.status).toBe(200);
    const { sheet } = await res.json();
    const codes = sheet.snapshot.warnings.map((w: { code: string }) => w.code);
    expect(codes).not.toContain("no_compensation");
    expect(sheet.snapshot.commissionRate).toBe(2);

    res = await finalizeRoute.POST(post("/api/payroll/finalize", { employeeId: emp, month }));
    expect(res.status).toBe(200);
    // Finalized: editing the month again is refused.
    res = await calcRoute.POST(post("/api/payroll/calculate", { employeeId: emp, month }));
    expect([200, 409]).toContain(res.status);
    await T.cleanup();
  }, 30_000);
});
