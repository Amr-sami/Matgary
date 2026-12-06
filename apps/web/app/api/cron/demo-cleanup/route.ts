import { NextRequest, NextResponse } from "next/server";
import { guardCronRequest } from "@/lib/cron/auth";

import { cleanupIdleDemoClones } from "@/lib/demo/clone-tenant";

// Sweep ephemeral demo tenants that nobody's touched for the idle window.
// Visitors who close the tab without clicking "خروج" would otherwise leave
// their clone behind; the sweep keeps the tenants table from accreting
// abandoned tenants.
//
// Auth: same Bearer-CRON_SECRET pattern as the other cron routes here.
// Schedule it from the platform cron (Vercel Cron, k8s CronJob, etc) every
// 30-60 min. Defaults to 1h idle TTL; pass ?idleMinutes=N to override.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RATE_LIMIT = 6;
const RATE_WINDOW_SEC = 60 * 60;
const DEFAULT_IDLE_MINUTES = 60;
const MIN_IDLE_MINUTES = 5;
const MAX_IDLE_MINUTES = 24 * 60;

function resolveIdleMinutes(req: NextRequest): number {
  const raw = req.nextUrl.searchParams.get("idleMinutes");
  if (!raw) return DEFAULT_IDLE_MINUTES;
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_IDLE_MINUTES;
  return Math.min(MAX_IDLE_MINUTES, Math.max(MIN_IDLE_MINUTES, Math.floor(n)));
}

export async function POST(req: NextRequest) {
  // Secret checked before the rate limit (lib/cron/auth.ts, audit SEC-03).
  const denied = await guardCronRequest(req, {
    bucket: "cron.demo-cleanup",
    limit: RATE_LIMIT,
    windowSec: RATE_WINDOW_SEC,
  });
  if (denied) return denied;

  const idleMinutes = resolveIdleMinutes(req);
  const deleted = await cleanupIdleDemoClones(idleMinutes * 60 * 1000);
  return NextResponse.json({ ok: true, deleted, idleMinutes });
}
