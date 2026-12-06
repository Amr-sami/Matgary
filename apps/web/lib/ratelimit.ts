import { redis } from "./redis";
import { globalKey } from "./cache";
import { logger } from "./logger";

// Sliding-window rate limiter implemented on Redis sorted sets. For each
// (scope, identifier) we keep a ZSET of attempt timestamps; on every check
// we drop entries older than the window, count what's left, and add the
// current attempt if we're admitting it.
//
// Atomic in a single Lua script so a burst of concurrent requests can't slip
// past the limit.
//
// Failure policy (SEC-23):
//   - Ordinary limiters FAIL OPEN on a Redis error: a cache outage must not
//     take the shop's tills down, and those limiters only protect capacity.
//   - Limiters guarding authentication (login, 2FA, password reset, admin
//     login, code verification) pass `failClosed: true` and FAIL CLOSED on a
//     Redis error: an attacker who can degrade Redis must not also get
//     unlimited password / code guesses. Every such refusal is logged as
//     `ratelimit.redis_error` (level error, `failClosed: true`) — the signal
//     to alert on.
//   - Redis NOT CONFIGURED at all (no REDIS_URL / CACHE_DISABLED=1 — local
//     dev and unit tests) is a deployment choice, not an outage: every
//     limiter stays open and a one-time warning is logged. Production always
//     runs with Redis (docker-compose / Dockerfile).

const SCRIPT = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window_ms = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local commit = ARGV[4] == "1"

redis.call("ZREMRANGEBYSCORE", key, 0, now - window_ms)
local count = redis.call("ZCARD", key)
if count >= limit then
  local oldest = redis.call("ZRANGE", key, 0, 0, "WITHSCORES")
  local resetAt = tonumber(oldest[2]) + window_ms
  return { 0, count, resetAt }
end
if commit then
  -- Score = timestamp; member = caller-supplied unique id so a reservation
  -- can later be released (ZREM) without touching anyone else's slot.
  redis.call("ZADD", key, now, ARGV[5])
  redis.call("PEXPIRE", key, window_ms)
end
return { 1, count + (commit and 1 or 0), now + window_ms }
`;

let warnedNoRedis = false;
function warnNoRedisOnce(): void {
  if (warnedNoRedis) return;
  warnedNoRedis = true;
  logger.warn({ event: "ratelimit.no_redis", detail: "rate limiting disabled — Redis not configured" });
}

export interface RateLimitResult {
  ok: boolean;
  /** Number of attempts already counted in the current window. */
  count: number;
  /** Unix ms when the oldest counted attempt expires (i.e. when one slot frees). */
  resetAt: number;
}

export interface RateLimitOptions {
  /** Max attempts permitted per window. */
  limit: number;
  /** Window length in seconds. */
  windowSec: number;
  /**
   * If true (default), a successful check counts the current attempt against
   * the budget. Set to false for a "peek" — useful when you only want to
   * commit failed attempts (e.g. login: increment only on bad password).
   */
  commit?: boolean;
  /**
   * SEC-23 — authentication limiters set this: when Redis is configured but
   * the call errors, the attempt is REFUSED (ok:false) instead of admitted.
   */
  failClosed?: boolean;
}

/**
 * Check (and optionally consume) one attempt against a sliding window.
 *
 * Example:
 *   const r = await rateLimit("login.ip", clientIp, { limit: 10, windowSec: 900 });
 *   if (!r.ok) return tooMany();
 */
export async function rateLimit(
  scope: string,
  identifier: string,
  opts: RateLimitOptions,
): Promise<RateLimitResult> {
  const r = await evalLimit(scope, identifier, opts, opts.commit !== false);
  return { ok: r.ok, count: r.count, resetAt: r.resetAt };
}

interface EvalResult extends RateLimitResult {
  /** Member written to the ZSET when the attempt was admitted and committed. */
  member: string | null;
}

async function evalLimit(
  scope: string,
  identifier: string,
  opts: RateLimitOptions,
  commit: boolean,
): Promise<EvalResult> {
  const now = Date.now();
  const windowMs = opts.windowSec * 1000;

  if (!redis) {
    // Not configured (dev / unit tests) — see the failure policy above.
    warnNoRedisOnce();
    return { ok: true, count: 0, resetAt: now + windowMs, member: null };
  }

  const key = globalKey("rl", scope, identifier);
  const member = `${now}:${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
  try {
    const res = (await redis.eval(
      SCRIPT,
      1,
      key,
      String(now),
      String(windowMs),
      String(opts.limit),
      commit ? "1" : "0",
      member,
    )) as [number, number, number];
    const ok = res[0] === 1;
    return {
      ok,
      count: res[1],
      resetAt: res[2],
      member: ok && commit ? member : null,
    };
  } catch (err) {
    logger.error({
      event: "ratelimit.redis_error",
      scope,
      failClosed: !!opts.failClosed,
      err: err instanceof Error ? err.message : String(err),
    });
    if (opts.failClosed) {
      return { ok: false, count: opts.limit, resetAt: now + windowMs, member: null };
    }
    return { ok: true, count: 0, resetAt: now + windowMs, member: null };
  }
}

/** A slot taken by `rateLimitReserve`. `release()` gives it back (e.g. after
 *  a SUCCESSFUL login, so honest sign-ins never spend the budget). */
export interface RateLimitReservation extends RateLimitResult {
  release: () => Promise<void>;
}

/**
 * SEC-15 — count the attempt atomically BEFORE the expensive / guessable
 * check (bcrypt, TOTP). The Lua script checks and records in one step, so N
 * concurrent requests can never all observe "under the limit": at most
 * `limit` of them are admitted per window. Callers release the slot when the
 * attempt turns out to be legitimate (correct password / code).
 */
export async function rateLimitReserve(
  scope: string,
  identifier: string,
  opts: Omit<RateLimitOptions, "commit">,
): Promise<RateLimitReservation> {
  const r = await evalLimit(scope, identifier, opts, true);
  const member = r.member;
  return {
    ok: r.ok,
    count: r.count,
    resetAt: r.resetAt,
    release: async () => {
      if (!member || !redis) return;
      try {
        await redis.zrem(globalKey("rl", scope, identifier), member);
      } catch (err) {
        logger.warn({
          event: "ratelimit.release_failed",
          scope,
          err: err instanceof Error ? err.message : String(err),
        });
      }
    },
  };
}

/**
 * Manually consume one attempt (used after we've already determined an
 * attempt was bad — e.g. wrong password). Always commits, never asks the
 * "would this be allowed" question.
 */
export async function rateLimitConsume(
  scope: string,
  identifier: string,
  opts: Omit<RateLimitOptions, "commit">,
): Promise<void> {
  await rateLimit(scope, identifier, { ...opts, commit: true });
}
