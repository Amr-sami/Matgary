// Single-flight guard for cron routes: a run that starts while the previous
// one is still going is skipped instead of overlapping it.
//
// A lease in Redis: SET NX with a random token and an expiry (`ttlMs`).
// While the run is alive the lease is renewed every `renewEveryMs`, but only
// while the key still holds OUR token (compare-and-pexpire), so a run never
// extends a lease that a newer run now owns. If a renewal finds the token
// gone, or Redis errors, the lease is marked lost and `lease.held()` turns
// false: the job must check it between units of work and stop. Release is
// compare-and-delete, so an older run can never delete a newer run's lease.
// A crashed process stops renewing, so its lease simply expires after
// `ttlMs`. The renewal timer is cleared in `finally` (success or error) and
// is unref'd, so it never keeps the process alive.
//
// Redis unavailable at acquire time → the run proceeds unlocked with
// `held()` always true: every cron keeps its own dedupe, the lease only
// removes the overlap window.

import crypto from "node:crypto";
import { redis } from "@/lib/redis";
import { logger } from "@/lib/logger";

const RELEASE_LUA = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;
const RENEW_LUA = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("pexpire", KEYS[1], ARGV[2]) else return 0 end`;

export interface CronLease {
  /** False once ownership is lost (a renewal found another token or failed). */
  held(): boolean;
}

export type CronLockResult<T> = { ran: true; value: T } | { ran: false };

export async function withCronLock<T>(
  name: string,
  ttlMs: number,
  fn: (lease: CronLease) => Promise<T>,
  opts: { renewEveryMs?: number } = {},
): Promise<CronLockResult<T>> {
  const key = `cron-lock:${name}`;
  const token = crypto.randomUUID();
  const renewEveryMs = opts.renewEveryMs ?? 60_000;
  let acquired = false;
  if (redis) {
    try {
      acquired = (await redis.set(key, token, "PX", ttlMs, "NX")) === "OK";
      if (!acquired) return { ran: false };
    } catch (err) {
      logger.warn({ event: "cron_lock.unavailable", name, reason: err instanceof Error ? err.message : String(err) });
    }
  }

  let lost = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  if (acquired && redis) {
    const client = redis;
    let renewing = false;
    timer = setInterval(() => {
      if (lost || renewing) return;
      renewing = true;
      client
        .eval(RENEW_LUA, 1, key, token, String(ttlMs))
        .then((r) => {
          if (Number(r) !== 1) {
            lost = true;
            logger.warn({ event: "cron_lock.lost", name });
          }
        })
        .catch((err) => {
          lost = true;
          logger.warn({ event: "cron_lock.renew_failed", name, reason: err instanceof Error ? err.message : String(err) });
        })
        .finally(() => {
          renewing = false;
        });
    }, renewEveryMs);
    timer.unref?.();
  }

  const lease: CronLease = { held: () => !lost };
  try {
    return { ran: true, value: await fn(lease) };
  } finally {
    if (timer) clearInterval(timer);
    if (acquired && redis) {
      await redis.eval(RELEASE_LUA, 1, key, token).catch(() => {});
    }
  }
}
