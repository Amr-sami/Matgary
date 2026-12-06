/**
 * Audit 2026-12, B2 — resolveTenantContext is cached as JSON for 60 s. On a
 * cache hit tenantSuspendedAt came back as an ISO string, and the JWT
 * callback / native session called `.toISOString()` on it, so a suspended
 * store got an error instead of the suspension screen.
 *
 * The cache is mocked to behave like Redis does on a hit: the value goes
 * through JSON.stringify → JSON.parse before it is returned.
 */
import { describe, expect, it, vi } from "vitest";

process.env.AUTH_SECRET ??= "auth-context-cache-dates-secret";

const SUSPENDED_AT = new Date("2026-11-30T10:00:00.000Z");
let cached: unknown = null;

vi.mock("@/lib/cache", () => ({
  cacheRemember: vi.fn(async (_key: string, _ttl: number, load: () => Promise<unknown>) => {
    // First call fills the "cache"; every call returns the JSON round trip,
    // exactly what Redis hands back on a hit.
    if (cached === null) cached = JSON.stringify(await load());
    return JSON.parse(cached as string);
  }),
  cacheBustPrefix: vi.fn(async () => {}),
  // The user-context loader reads the cache with cacheGet (SEC-14 refill-race
  // guard): a hit on the context key is the JSON round trip, exactly what
  // Redis hands back; bust stamps are absent.
  cacheGet: vi.fn(async (key: string) =>
    cached !== null && key.startsWith("g:userctx:") && !key.startsWith("g:userctx:bust:")
      ? JSON.parse(cached as string)
      : null,
  ),
  cacheSet: vi.fn(async () => {}),
  cacheDel: vi.fn(async () => {}),
  globalKey: (...parts: (string | number)[]) => ["g", ...parts.map(String)].join(":"),
  tenantKey: (t: string, ...parts: (string | number)[]) => ["t", t, ...parts.map(String)].join(":"),
}));

// Auth.js cannot load under Vitest (it imports next/server); only
// resolveTenantContext is under test, so stub the framework pieces.
vi.mock("next-auth", () => ({
  default: () => ({ handlers: {}, auth: async () => null, signIn: async () => {}, signOut: async () => {} }),
}));
vi.mock("next-auth/providers/credentials", () => ({ default: (c: unknown) => c }));
vi.mock("@auth/drizzle-adapter", () => ({ DrizzleAdapter: () => ({}) }));
vi.mock("@/lib/auth.config", () => ({ authConfig: { providers: [], callbacks: {} } }));

const { resolveTenantContext } = await import("@/lib/auth");
const cache = await import("@/lib/cache");

describe("resolveTenantContext on a cache hit (B2)", () => {
  it("returns tenantSuspendedAt as a Date, so .toISOString() works", async () => {
    cached = JSON.stringify({
      tenantId: "t1",
      tenantSlug: "s",
      role: "owner",
      permissions: [],
      onboardingComplete: true,
      mustChangePassword: false,
      subscriptionAccessActive: true,
      subscriptionStatus: "active",
      tokenVersion: 0,
      locale: "ar",
      tenantSuspendedAt: SUSPENDED_AT,
      tenantSuspendedReason: "unpaid",
      isDemo: false,
    });
    const ctx = await resolveTenantContext("u1");
    expect(vi.mocked(cache.cacheGet)).toHaveBeenCalledWith("g:userctx:u1");
    expect(ctx.tenantSuspendedAt).toBeInstanceOf(Date);
    expect(ctx.tenantSuspendedAt?.toISOString()).toBe(SUSPENDED_AT.toISOString());
    expect(ctx.tenantSuspendedReason).toBe("unpaid");
  });

  it("keeps null for a store that is not suspended", async () => {
    cached = JSON.stringify({ tenantId: "t1", permissions: [], tenantSuspendedAt: null, tenantSuspendedReason: null });
    const ctx = await resolveTenantContext("u2");
    expect(ctx.tenantSuspendedAt).toBeNull();
  });
});
