import { NextRequest, NextResponse } from "next/server";
import { guardCronRequest } from "@/lib/cron/auth";
import { logger } from "@/lib/logger";
import { runCollectionsTick } from "@/lib/repo/collections-tick";
import { withCronLock } from "@/lib/cron/lock";

// Digital collections tick (mobile-dev-docs/15-digital-collections/13 §4.10,
// 03 §B.7). Pinned to */15 in the compose cron service (spec 16): 5 pokes per
// sliding hour, inside guardCronRequest's default 6/h per IP.
//   M1: staleSweep (grouped stale alerts) · limitSweep (wallet limit warnings)
//   M2 (13-C, with spec 07): silentSourceSweep · lateRematch (both behind
//   COLLECTIONS_INGEST_ENABLED) · rawPurge (raw-text retention, every tenant,
//   no flag — never remove or slow this route below hourly, spec 16 Q13)
// The JSON result is printed by the cron sidecar into /var/log/cron.log and
// monitored by spec 16 (`truncated`, `ms`, `failures`).

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const blocked = await guardCronRequest(req, { bucket: "collections-tick" });
  if (blocked) return blocked;
  // One run at a time (audit 2026-12, P2): the jobs below send messages or
  // write data with check-then-act dedupe, so an overlapping run could repeat
  // them. Lease renewed every 60 s while alive; expires 10 min after a crash.
  const outcome = await withCronLock("collections-tick", 10 * 60_000, async () => {
    const result = await runCollectionsTick({ now: new Date() });
    logger.info({ event: "cron.collections_tick", ...result });
    return NextResponse.json({ ok: true, ...result });
  });
  if (!outcome.ran) return NextResponse.json({ skipped: "already_running" });
  return outcome.value;
}
