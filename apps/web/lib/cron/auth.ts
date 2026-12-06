// Shared bearer-token + IP-rate-limit helpers for the `/api/cron/*` routes.
//
// Security model (copied from app/api/cron/recurring-expenses/route.ts —
// the canonical implementation kept inline there for historical reasons,
// duplicated here so newer cron endpoints don't drift):
//
//   - Refuses without a CRON_SECRET in env (no implicit "open mode").
//   - Constant-time bearer-token compare against the Authorization header.
//   - POST only — GET is browsable / cacheable / loggable, POST is not.
//   - Rate-limited per source IP so a leaked secret can't be used to
//     hammer the route into expensive work. The secret is checked BEFORE
//     the limit so unauthenticated calls never consume the bucket.
//   - 401 returned without leaking *why* it was rejected.

import { NextRequest, NextResponse } from "next/server";
import { recordCronRun } from "@/lib/it/telemetry";
import { createHash, timingSafeEqual } from "node:crypto";
import { rateLimit } from "@/lib/ratelimit";
import { clientIp } from "@/lib/request-ip";

// Re-exported so existing cron callers keep their import; the trust order
// (cf-connecting-ip / last x-forwarded-for hop / x-real-ip) lives in one place.
export { clientIp };

function bearerToken(req: NextRequest): string | null {
  const auth = req.headers.get("authorization") ?? "";
  if (!auth.toLowerCase().startsWith("bearer ")) return null;
  return auth.slice(7).trim();
}

/** Constant-time compare of the bearer against CRON_SECRET. Both sides are
 *  hashed first so the comparison length never depends on the input (no
 *  length oracle) and timingSafeEqual always gets equal-length buffers. */
export function checkCronSecret(provided: string | null): boolean {
  const expected = process.env.CRON_SECRET ?? "";
  if (!expected) return false;
  if (!provided) return false;
  const a = createHash("sha256").update(expected, "utf8").digest();
  const b = createHash("sha256").update(provided, "utf8").digest();
  return timingSafeEqual(a, b);
}

export interface CronGuardOpts {
  /** Unique key for the rate-limit bucket per IP. Use the route name. */
  bucket: string;
  /** Calls per window per IP. Default 6. */
  limit?: number;
  /** Window in seconds. Default 1 hour. */
  windowSec?: number;
}

/** Returns a NextResponse if the request should be rejected; otherwise null
 *  meaning "proceed". Use at the top of every cron POST handler. */
export async function guardCronRequest(
  req: NextRequest,
  opts: CronGuardOpts,
): Promise<NextResponse | null> {
  // Secret FIRST (audit SEC-03 / G-4): an unauthenticated caller — including
  // an SSRF self-request, which shares the real cron container's "unknown"
  // IP bucket — must not consume the bucket and lock the real jobs out.
  if (!checkCronSecret(bearerToken(req))) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  // The limit then only caps a leaked-secret holder.
  const ip = clientIp(req);
  const limit = await rateLimit(opts.bucket, ip, {
    limit: opts.limit ?? 6,
    windowSec: opts.windowSec ?? 60 * 60,
  });
  if (!limit.ok) {
    return NextResponse.json({ error: "rate limited" }, { status: 429 });
  }
  void recordCronRun(req.nextUrl.pathname);
  return null;
}
