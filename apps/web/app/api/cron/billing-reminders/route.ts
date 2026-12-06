import { NextRequest, NextResponse } from "next/server";

import { guardCronRequest } from "@/lib/cron/auth";
import { runRenewalReminders } from "@/lib/billing/reminders";
import { withCronLock } from "@/lib/cron/lock";

/**
 * Daily renewal reminders with a pay link (lib/billing/reminders.ts).
 * Scheduled by the cron sidecar (docker-compose.prod.yml BILLING_REMINDERS_CRON).
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const blocked = await guardCronRequest(req, { bucket: "cron.billing_reminders" });
  if (blocked) return blocked;
  // One run at a time (audit 2026-12, P2): the jobs below send messages or
  // write data with check-then-act dedupe, so an overlapping run could repeat
  // them. Lease renewed every 60 s while alive; expires 10 min after a crash.
  const outcome = await withCronLock("billing-reminders", 10 * 60_000, async () => {
    const result = await runRenewalReminders();
    return NextResponse.json({ ok: true, ...result });
  });
  if (!outcome.ran) return NextResponse.json({ skipped: "already_running" });
  return outcome.value;
}
