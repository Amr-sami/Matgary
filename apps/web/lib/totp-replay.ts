import { globalKey } from "@/lib/cache";
import { logger } from "@/lib/logger";
import { redis } from "@/lib/redis";
import { matchTotpStep } from "@/lib/totp";

// L-A2 — one-time use of TOTP codes.
//
// A code is valid for its 30 s step plus one step either side (clock skew),
// so without bookkeeping the same 6 digits work for ~90 s: a code read over a
// shoulder, from a phishing proxy or from a log could be replayed inside that
// window. Every place that ACCEPTS a TOTP code now records the time step it
// matched, per principal, and refuses any step that is not strictly newer
// than the last accepted one. The ±1 window itself is unchanged.
//
// Storage: one Redis key per principal holding the last accepted step, set
// and compared in a single Lua call (no read-then-write race between two
// parallel logins with the same code), expiring once no in-window code can be
// older than it. Failure policy matches the auth rate limits (SEC-23):
//   - Redis not configured (dev / unit tests) → allowed, logged once;
//   - Redis configured but erroring           → REFUSED (fail closed).

/** Last accepted step + window + slack, in seconds. */
const KEY_TTL_SEC = 5 * 60;

const CLAIM_SCRIPT = `
local cur = redis.call('GET', KEYS[1])
if cur and tonumber(cur) >= tonumber(ARGV[1]) then
  return 0
end
redis.call('SET', KEYS[1], ARGV[1], 'EX', tonumber(ARGV[2]))
return 1
`;

export type TotpPrincipal = `user:${string}` | `admin:${string}`;

function stepKey(principal: TotpPrincipal): string {
  return globalKey("totp", "step", principal);
}

let warnedNoRedis = false;

/** Record `step` as accepted for `principal`. False when it (or a newer step)
 *  was already accepted — i.e. a replay — or when Redis errors. */
export async function claimTotpStep(principal: TotpPrincipal, step: number): Promise<boolean> {
  if (!redis) {
    if (!warnedNoRedis) {
      warnedNoRedis = true;
      logger.warn({ event: "totp.replay_guard_disabled", reason: "redis_not_configured" });
    }
    return true;
  }
  try {
    const r = await redis.eval(CLAIM_SCRIPT, 1, stepKey(principal), String(step), String(KEY_TTL_SEC));
    return Number(r) === 1;
  } catch (err) {
    logger.error({
      event: "totp.replay_guard_error",
      err: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * Verify a TOTP code AND consume its time step for `principal`. Use this
 * instead of `verifyTotp` wherever a code grants something (login, MFA
 * enrolment, 2FA disable / recovery-code regeneration).
 */
export async function verifyTotpOnce(
  principal: TotpPrincipal,
  token: string,
  secret: string,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const step = matchTotpStep(token, secret, nowSec);
  if (step === null) return false;
  const fresh = await claimTotpStep(principal, step);
  if (!fresh) {
    logger.warn({ event: "totp.replay_refused", principal: principal.split(":")[0] });
  }
  return fresh;
}
