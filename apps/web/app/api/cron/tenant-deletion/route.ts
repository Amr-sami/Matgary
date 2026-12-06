import { NextRequest, NextResponse } from "next/server";
import { executePendingDeletions } from "@/lib/repo/tenant-deletion";
import { rateLimit } from "@/lib/ratelimit";
import { clientIp } from "@/lib/request-ip";
import { withCronLock } from "@/lib/cron/lock";
import { checkCronSecret } from "@/lib/cron/auth";

// H12 — daily sweep that hard-deletes any tenant past its
// deletion_scheduled_at. Same security envelope as the other cron routes:
//
//   - Refuses without CRON_SECRET in env (no implicit open mode).
//   - Constant-time bearer compare against the Authorization header.
//   - POST only.
//   - IP-rate-limited (6 / h) to neuter a leaked secret.
//
// Designed to be poked once per day at 03:00 UTC by the compose `cron`
// sidecar.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CRON_RL_LIMIT = 6;
const CRON_RL_WINDOW_SEC = 60 * 60;

function unauthorized() {
  return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
}

export async function POST(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return unauthorized();
  const auth = req.headers.get("authorization") ?? "";
  const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
  if (!m || !checkCronSecret(m[1]!.trim())) return unauthorized();

  const ip = clientIp(req);
  const rl = await rateLimit("cron.tenant_deletion", ip, {
    limit: CRON_RL_LIMIT,
    windowSec: CRON_RL_WINDOW_SEC,
  });
  if (!rl.ok) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  // One run at a time (audit 2026-12, P2): the jobs below send messages or
  // write data with check-then-act dedupe, so an overlapping run could repeat
  // them. Lease renewed every 60 s while alive; expires 10 min after a crash.
  const outcome = await withCronLock("tenant-deletion", 10 * 60_000, async () => {
    const result = await executePendingDeletions();
    return NextResponse.json({ ok: true, purged: result.purged });
  });
  if (!outcome.ran) return NextResponse.json({ skipped: "already_running" });
  return outcome.value;
}
