/**
 * Scoped rate-limit cleanup for DB/Redis-backed auth suites.
 *
 * The suites used to `KEYS matgary:*:rl:*` + DEL — every rate-limit bucket of
 * every env prefix on the shared Redis DB, i.e. the live state of any other
 * process (a dev server, a parallel suite) pointed at it. This deletes only
 * buckets under THIS process's key prefix whose identifier contains one of
 * the caller's own markers (fixture slug / ids / emails / synthetic IPs).
 */
import { globalKey } from "@/lib/cache";
import { redis } from "@/lib/redis";

export async function wipeOwnRateLimitKeys(markers: ReadonlyArray<string | null | undefined>): Promise<void> {
  if (!redis) return;
  const own = markers.filter((m): m is string => typeof m === "string" && m.length >= 4);
  if (own.length === 0) return;
  const prefix = `${globalKey("rl")}:`;
  let cursor = "0";
  const doomed: string[] = [];
  do {
    const [next, keys] = await redis.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 500);
    cursor = next;
    for (const k of keys) {
      const rest = k.slice(prefix.length);
      if (own.some((m) => rest.includes(m))) doomed.push(k);
    }
  } while (cursor !== "0");
  if (doomed.length) await redis.del(...doomed);
}
