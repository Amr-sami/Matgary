import { NextRequest, NextResponse } from "next/server";
import { guardCronRequest } from "@/lib/cron/auth";
import { pruneActivityAllTenants } from "@/lib/repo/activity";

// Daily retention sweep for activity_logs. The audit table is otherwise
// append-only and grows forever; without partitioning, we just delete rows
// older than ACTIVITY_LOG_RETENTION_DAYS. Default is 730 days = 2 years,
// which matches Egypt's PDPL (Law 151/2020) reasonable-retention guidance.
//
// Same auth model as the other cron routes:
//   - Bearer token from CRON_SECRET, timingSafeEqual
//   - POST only
//   - Per-IP rate limit
//
// Note: this is a stop-gap. Once any single tenant pushes the table past a
// few hundred GB, swap to native PG partitioning (PARTITION BY RANGE
// (created_at)) — see task.md "Activity log retention" backlog item.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RATE_LIMIT = 6;
const RATE_WINDOW_SEC = 60 * 60;
const DEFAULT_RETENTION_DAYS = 730;

function resolveRetentionDays(): number {
  const raw = process.env.ACTIVITY_LOG_RETENTION_DAYS;
  if (!raw) return DEFAULT_RETENTION_DAYS;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_RETENTION_DAYS;
  // Clamp to 30..3650 so a fat-fingered env var can't accidentally nuke
  // every audit row (or keep them so long the table is useless).
  return Math.max(30, Math.min(3650, Math.floor(n)));
}

export async function POST(req: NextRequest) {
  // Secret checked before the rate limit (lib/cron/auth.ts, audit SEC-03).
  const denied = await guardCronRequest(req, {
    bucket: "cron.activity_cleanup",
    limit: RATE_LIMIT,
    windowSec: RATE_WINDOW_SEC,
  });
  if (denied) return denied;

  const retentionDays = resolveRetentionDays();
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);

  const result = await pruneActivityAllTenants(cutoff);

  return NextResponse.json({
    ok: true,
    retentionDays,
    cutoff: cutoff.toISOString(),
    ...result,
  });
}
