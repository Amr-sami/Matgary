/**
 * Audit 2026-12, P2 — cron jobs that send messages or write data run one at a
 * time under the same lease as the attendance sweep (lib/cron/lock.ts, tested
 * in cron-lock.test.ts). Here: each route takes the lease with its own name,
 * answers "already_running" without doing any work when another run holds it,
 * and still refuses unauthenticated calls before touching the lease.
 */
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const ROUTES = [
  "reports-tick",
  "digest-tick",
  "low-stock-sweep",
  "collections-tick",
  "billing-reminders",
  "notifications-digest",
  "tenant-deletion",
] as const;

afterEach(() => {
  vi.resetModules();
  vi.doUnmock("@/lib/cron/lock");
  vi.doUnmock("@/lib/cron/auth");
  vi.doUnmock("@/lib/ratelimit");
});

async function load(name: string, opts: { authorized: boolean }) {
  const lock = vi.fn(async () => ({ ran: false as const }));
  vi.doMock("@/lib/cron/lock", () => ({ withCronLock: lock }));
  vi.doMock("@/lib/cron/auth", async (orig) => ({
    ...(await orig<typeof import("@/lib/cron/auth")>()),
    guardCronRequest: async () => (opts.authorized ? null : new Response(null, { status: 401 })),
    checkSecret: () => opts.authorized,
  }));
  vi.doMock("@/lib/ratelimit", () => ({ rateLimit: async () => ({ ok: true, count: 1, resetAt: Date.now() }) }));
  process.env.CRON_SECRET = "cron-test-secret";
  const route = await import(`@/app/api/cron/${name}/route`);
  const req = new NextRequest(`http://localhost/api/cron/${name}`, {
    method: "POST",
    headers: { authorization: `Bearer ${opts.authorized ? "cron-test-secret" : "wrong"}` },
  });
  return { res: (await route.POST(req)) as Response, lock };
}

describe("cron jobs run one at a time", () => {
  it.each(ROUTES)("%s: skips without working while another run holds the lease", async (name) => {
    const { res, lock } = await load(name, { authorized: true });
    expect(lock).toHaveBeenCalledWith(name, 10 * 60_000, expect.any(Function));
    expect(await res.json()).toEqual({ skipped: "already_running" });
  });

  it.each(ROUTES)("%s: unauthorized calls are refused before the lease", async (name) => {
    const { res, lock } = await load(name, { authorized: false });
    expect(res.status).toBe(401);
    expect(lock).not.toHaveBeenCalled();
  });
});
