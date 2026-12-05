// IT dashboard telemetry — cheap counters and ring buffers in Redis.
//
// Written from hot paths (request errors, mail sends, push sends, cron
// pokes, the 5-minute probe), read by /api/admin/it. Every writer is
// fire-and-forget and swallows its own failures: observability must never
// break the request it is observing. No Redis (local dev without REDIS_URL)
// → every call is a no-op and the dashboard shows empty series.
//
// Keys (prefix it:):
//   it:err:recent              LIST  last 100 server errors (JSON)
//   it:err:h:<hourEpoch>       INT   server errors in that UTC hour (TTL 8d)
//   it:cnt:<name>:d:<YYYYMMDD> INT   daily counters, e.g. mail.ok, push.err
//   it:probe:<name>            LIST  last 2016 probe samples ≈ 7 days at 5 min
//   it:cron:<bucket>           STR   ISO time of the last authorised cron poke

import { redis } from "@/lib/redis";

const HOUR = 3_600_000;
const ERR_TTL_SEC = 8 * 24 * 3600;
const CNT_TTL_SEC = 35 * 24 * 3600;
const PROBE_KEEP = 2016;

export interface ServerErrorSample {
  at: string;
  path: string;
  method: string;
  routeType: string;
  message: string;
  digest: string | null;
}

export interface ProbeSample {
  at: string;
  ms: number;
  ok: boolean;
  detail?: string;
}

function dayKey(d = new Date()): string {
  return d.toISOString().slice(0, 10).replace(/-/g, "");
}

/** Strip query strings (tokens, emails) before anything is stored. */
function cleanPath(path: string): string {
  return (path || "").split("?")[0]!.slice(0, 200);
}

export async function recordServerError(e: {
  path: string;
  method: string;
  routeType?: string;
  message: string;
  digest?: string | null;
}): Promise<void> {
  if (!redis) return;
  try {
    const hour = Math.floor(Date.now() / HOUR);
    const sample: ServerErrorSample = {
      at: new Date().toISOString(),
      path: cleanPath(e.path),
      method: e.method,
      routeType: e.routeType ?? "route",
      message: (e.message || "Error").slice(0, 300),
      digest: e.digest ?? null,
    };
    await redis
      .multi()
      .incr(`it:err:h:${hour}`)
      .expire(`it:err:h:${hour}`, ERR_TTL_SEC)
      .lpush("it:err:recent", JSON.stringify(sample))
      .ltrim("it:err:recent", 0, 99)
      .exec();
  } catch {
    /* never throw from telemetry */
  }
}

/** Daily counter, e.g. bump("mail.ok"), bump("push.err", 3). */
export async function bump(name: string, by = 1): Promise<void> {
  if (!redis || by <= 0) return;
  try {
    const k = `it:cnt:${name}:d:${dayKey()}`;
    await redis.multi().incrby(k, by).expire(k, CNT_TTL_SEC).exec();
  } catch {
    /* ignore */
  }
}

export async function recordProbe(name: string, sample: Omit<ProbeSample, "at">): Promise<void> {
  if (!redis) return;
  try {
    const s: ProbeSample = { at: new Date().toISOString(), ...sample };
    await redis
      .multi()
      .lpush(`it:probe:${name}`, JSON.stringify(s))
      .ltrim(`it:probe:${name}`, 0, PROBE_KEEP - 1)
      .exec();
  } catch {
    /* ignore */
  }
}

export async function recordCronRun(bucket: string): Promise<void> {
  if (!redis) return;
  try {
    await redis.set(`it:cron:${bucket}`, new Date().toISOString(), "EX", 30 * 24 * 3600);
  } catch {
    /* ignore */
  }
}

// ─── Readers (dashboard) ─────────────────────────────────────────────────────

export async function readRecentErrors(limit = 50): Promise<ServerErrorSample[]> {
  if (!redis) return [];
  try {
    const rows = await redis.lrange("it:err:recent", 0, limit - 1);
    return rows.map((r) => JSON.parse(r) as ServerErrorSample);
  } catch {
    return [];
  }
}

/** Errors per hour for the last `hours` hours, oldest first. */
export async function readErrorsByHour(hours = 48): Promise<{ hour: string; count: number }[]> {
  const now = Math.floor(Date.now() / HOUR);
  const ids = Array.from({ length: hours }, (_, i) => now - (hours - 1 - i));
  if (!redis) return ids.map((h) => ({ hour: new Date(h * HOUR).toISOString(), count: 0 }));
  try {
    const vals = await redis.mget(ids.map((h) => `it:err:h:${h}`));
    return ids.map((h, i) => ({ hour: new Date(h * HOUR).toISOString(), count: Number(vals[i] ?? 0) }));
  } catch {
    return ids.map((h) => ({ hour: new Date(h * HOUR).toISOString(), count: 0 }));
  }
}

/** Daily totals for a counter over the last `days` days, oldest first. */
export async function readDaily(name: string, days = 14): Promise<{ day: string; count: number }[]> {
  const list = Array.from({ length: days }, (_, i) => {
    const d = new Date(Date.now() - (days - 1 - i) * 86_400_000);
    return { key: dayKey(d), day: d.toISOString().slice(0, 10) };
  });
  if (!redis) return list.map((l) => ({ day: l.day, count: 0 }));
  try {
    const vals = await redis.mget(list.map((l) => `it:cnt:${name}:d:${l.key}`));
    return list.map((l, i) => ({ day: l.day, count: Number(vals[i] ?? 0) }));
  } catch {
    return list.map((l) => ({ day: l.day, count: 0 }));
  }
}

export async function readProbe(name: string, limit = PROBE_KEEP): Promise<ProbeSample[]> {
  if (!redis) return [];
  try {
    const rows = await redis.lrange(`it:probe:${name}`, 0, limit - 1);
    return rows.map((r) => JSON.parse(r) as ProbeSample).reverse(); // oldest first
  } catch {
    return [];
  }
}

export async function readCronRuns(buckets: readonly string[]): Promise<Record<string, string | null>> {
  const out: Record<string, string | null> = {};
  for (const b of buckets) out[b] = null;
  if (!redis || buckets.length === 0) return out;
  try {
    const vals = await redis.mget(buckets.map((b) => `it:cron:${b}`));
    buckets.forEach((b, i) => (out[b] = vals[i] ?? null));
  } catch {
    /* ignore */
  }
  return out;
}
