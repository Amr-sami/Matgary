/**
 * SEC-14 residual — user-context cache refill race.
 *
 * A context load that read the DB just before a revocation used to write its
 * stale bundle back into the cache right after the revocation's bust, keeping
 * a revoked cookie (old token_version) valid for the 60 s TTL. The bust now
 * leaves a stamp and a load that started before it does not cache.
 * Real Postgres + Redis; the revocation is injected mid-load.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

process.env.AUTH_SECRET ??= "refill-race-secret";

const H = vi.hoisted(() => ({ midLoad: null as null | (() => Promise<void>) }));

vi.mock("next-auth", () => ({
  default: () => ({ handlers: {}, signIn: async () => {}, signOut: async () => {}, auth: async () => null }),
}));
vi.mock("next-auth/providers/credentials", () => ({ default: (c: unknown) => c }));
vi.mock("@auth/drizzle-adapter", () => ({ DrizzleAdapter: () => ({}) }));
// The subscription lookup is the last step of the load: run the injected
// "concurrent revocation" there, after the user row (token_version) was read.
vi.mock("@/lib/repo/subscriptions", () => ({
  ensureSubscription: async () => {
    if (H.midLoad) await H.midLoad();
    return { isAccessActive: true, status: "active" };
  },
}));

const { db } = await import("@/lib/db");
const { redis } = await import("@/lib/redis");
const { cacheGet } = await import("@/lib/cache");
const { resolveTenantContext } = await import("@/lib/auth");
const { revokeUserSessions, userContextKey } = await import("@/lib/session-revocation");
const F = await import("./_auth-fixtures");

let fx: Awaited<ReturnType<typeof F.makeTenant>>;

beforeAll(async () => {
  if (!redis) throw new Error("needs Redis");
  fx = await F.makeTenant("refill");
}, 60_000);

afterAll(async () => {
  await F.dropTenant(fx.tenantId);
}, 60_000);

describe("user-context cache refill race", () => {
  it("a load overtaken by a revocation does not cache the stale token_version", async () => {
    await redis!.del(userContextKey(fx.ownerId));
    const [{ tv }] = await F.rows<{ tv: number }>(
      db.execute(sql`SELECT token_version AS tv FROM users WHERE id = ${fx.ownerId}`),
    );
    H.midLoad = async () => {
      H.midLoad = null;
      await revokeUserSessions(fx.ownerId, "sign_out_everywhere");
    };
    const stale = await resolveTenantContext(fx.ownerId);
    expect(stale.tokenVersion).toBe(Number(tv)); // this request saw the old value…
    expect(await cacheGet(userContextKey(fx.ownerId))).toBeNull(); // …but did not cache it
    const next = await resolveTenantContext(fx.ownerId);
    expect(next.tokenVersion).toBe(Number(tv) + 1);
  });

  it("an undisturbed load is cached as before", async () => {
    await redis!.del(userContextKey(fx.ownerId));
    // Bust stamps from the previous test are older than this load.
    await new Promise((r) => setTimeout(r, 5));
    await resolveTenantContext(fx.ownerId);
    expect(await cacheGet(userContextKey(fx.ownerId))).not.toBeNull();
  });
});
