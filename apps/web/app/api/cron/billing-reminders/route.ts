import { NextRequest, NextResponse } from "next/server";

import { guardCronRequest } from "@/lib/cron/auth";
import { runRenewalReminders } from "@/lib/billing/reminders";

/**
 * Daily renewal reminders with a pay link (lib/billing/reminders.ts).
 * Scheduled by the cron sidecar (docker-compose.prod.yml BILLING_REMINDERS_CRON).
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const blocked = await guardCronRequest(req, { bucket: "cron.billing_reminders" });
  if (blocked) return blocked;
  const result = await runRenewalReminders();
  return NextResponse.json({ ok: true, ...result });
}
