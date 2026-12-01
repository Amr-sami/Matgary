import { sql } from "drizzle-orm";

import { getAdminDb } from "@/lib/admin/db";
import { sendPayLinkEmail, type ReminderKind } from "@/lib/billing/pay-link-email";

/**
 * Daily renewal reminders. EasyKash payments are prepaid and never renew on
 * their own, so every trial and paid period ends — the owner gets an email
 * with a fresh pay link:
 *
 *   before the end: 10, 7, 3 days · last day (ends within 24 h)
 *   after the end:  same day, then 1, 3, 7 days (store is view-only)
 *
 * Each (store, reminder, end date) is sent at most once
 * (billing_reminders_sent). Lifetime plans, demo stores and suspended
 * stores are skipped. Platform job: scans across stores with the admin pool.
 */

const DAY = 24 * 60 * 60 * 1000;
const BEFORE = new Set([10, 7, 3]);
// 0 = the day it ends: the owner gets the pay link the same day the app goes
// read-only (the app itself never shows a purchase prompt).
const AFTER = new Set([0, 1, 3, 7]);

type Row = {
  tenant_id: string;
  status: string;
  plan: string;
  trial_ends_at: string | Date;
  current_period_ends_at: string | Date | null;
};

function pickReminder(row: Row, now: number): { reminder: ReminderKind; key: string; end: Date } | null {
  if (row.plan === "lifetime") return null;
  const trial = row.status === "trialing";
  const endRaw = trial ? row.trial_ends_at : row.current_period_ends_at;
  if (!endRaw) return null;
  const end = new Date(endRaw);
  const ms = end.getTime() - now;
  if (ms > 0) {
    const daysLeft = Math.ceil(ms / DAY);
    if (daysLeft === 1) return { reminder: { kind: "lastDay", trial }, key: "last_day", end };
    if (BEFORE.has(daysLeft)) return { reminder: { kind: "before", days: daysLeft, trial }, key: `before_${daysLeft}`, end };
    return null;
  }
  const daysSince = Math.floor(-ms / DAY);
  if (AFTER.has(daysSince)) return { reminder: { kind: "ended" }, key: `after_${daysSince}`, end };
  return null;
}

export interface ReminderRunResult {
  scanned: number;
  sent: number;
  failed: number;
}

export async function runRenewalReminders(now = Date.now()): Promise<ReminderRunResult> {
  const adb = getAdminDb();
  const res = (await adb.execute(sql`
    SELECT s.tenant_id::text AS tenant_id, s.status, s.plan, s.trial_ends_at, s.current_period_ends_at
      FROM subscriptions s
      JOIN tenants t ON t.id = s.tenant_id
     WHERE t.is_demo = false
       AND t.suspended_at IS NULL
       AND t.deletion_scheduled_at IS NULL
  `)) as unknown;
  const rows = (Array.isArray(res) ? res : ((res as { rows?: Row[] }).rows ?? [])) as Row[];

  let sent = 0;
  let failed = 0;
  for (const row of rows) {
    const pick = pickReminder(row, now);
    if (!pick) continue;
    const endsOn = pick.end.toISOString().slice(0, 10);
    // Claim the slot first so a concurrent run can't send it twice.
    const claim = (await adb.execute(sql`
      INSERT INTO billing_reminders_sent (tenant_id, kind, access_ends_on)
      VALUES (${row.tenant_id}::uuid, ${pick.key}, ${endsOn}::date)
      ON CONFLICT DO NOTHING
      RETURNING tenant_id
    `)) as unknown;
    const claimed = Array.isArray(claim) ? claim.length : ((claim as { rows?: unknown[] }).rows?.length ?? 0);
    if (!claimed) continue;
    const out = await sendPayLinkEmail(row.tenant_id, pick.reminder).catch(() => null);
    if (out?.delivered) sent++;
    else {
      failed++;
      // Release the slot so tomorrow's run can retry a failed send.
      await adb.execute(sql`
        DELETE FROM billing_reminders_sent
         WHERE tenant_id = ${row.tenant_id}::uuid AND kind = ${pick.key} AND access_ends_on = ${endsOn}::date
      `);
    }
  }
  return { scanned: rows.length, sent, failed };
}
