// Single-flight guard for cron routes: a run that starts while the previous
// one is still going is skipped instead of overlapping it.
//
// Redis SET NX with a random token and an expiry, so a crashed run can never
// block the next ones for longer than `ttlMs`. Released only by the holder
// (compare-and-delete). Redis unavailable → the run proceeds: every cron
// keeps its own dedupe, the lock only removes the overlap window.

import crypto from "node:crypto";
import { redis } from "@/lib/redis";
import { logger } from "@/lib/logger";

const RELEASE_LUA = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

export type CronLockResult<T> = { ran: true; value: T } | { ran: false };

export async function withCronLock<T>(
  name: string,
  ttlMs: number,
  fn: () => Promise<T>,
): Promise<CronLockResult<T>> {
  const key = `cron-lock:${name}`;
  const token = crypto.randomUUID();
  let held = false;
  if (redis) {
    try {
      held = (await redis.set(key, token, "PX", ttlMs, "NX")) === "OK";
      if (!held) return { ran: false };
    } catch (err) {
      logger.warn({ event: "cron_lock.unavailable", name, reason: err instanceof Error ? err.message : String(err) });
    }
  }
  try {
    return { ran: true, value: await fn() };
  } finally {
    if (held && redis) {
      await redis.eval(RELEASE_LUA, 1, key, token).catch(() => {});
    }
  }
}
