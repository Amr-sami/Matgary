/**
 * SEC-15 / SEC-23 — credential-guessing limits are counted atomically BEFORE
 * the check, so a parallel burst cannot get more than the limit evaluated,
 * and auth limiters fail CLOSED when Redis errors.
 *
 * Real Redis + real Postgres. The bursts go through the real handlers:
 *   - POST /api/v1/auth/login (native),
 *   - the web Credentials provider's authorize() (lib/auth.ts),
 *   - the native 2FA challenge redemption (per-user second-factor budget),
 *   - POST /api/admin/auth/login.
 * bcrypt / verifyTotp are wrapped in spies to COUNT how many guesses were
 * actually evaluated, which is the property that matters.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { sql } from "drizzle-orm";

process.env.AUTH_SECRET ??= "auth-throttle-burst-test-secret";

const H = vi.hoisted(() => ({
  headers: {} as Record<string, string>,
  cfg: null as null | { providers: Array<{ authorize: (raw: unknown, req: unknown) => Promise<unknown> }> },
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(H.headers),
  cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
}));
vi.mock("next-auth", () => ({
  default: (cfg: typeof H.cfg) => {
    H.cfg = cfg;
    return { handlers: {}, signIn: async () => {}, signOut: async () => {}, auth: async () => null };
  },
}));
vi.mock("next-auth/providers/credentials", () => ({ default: (c: unknown) => c }));
vi.mock("@auth/drizzle-adapter", () => ({ DrizzleAdapter: () => ({}) }));

// Count every bcrypt comparison and every TOTP verification.
const counters = vi.hoisted(() => ({ bcrypt: 0, totp: 0 }));
vi.mock("bcryptjs", async (orig) => {
  const real = (await orig()) as typeof import("bcryptjs") & { default: typeof import("bcryptjs") };
  const compare = async (a: string, b: string) => {
    counters.bcrypt++;
    return real.default.compare(a, b);
  };
  return { ...real, compare, default: { ...real.default, compare } };
});
vi.mock("@/lib/totp", async (orig) => {
  const real = (await orig()) as typeof import("@/lib/totp");
  return {
    ...real,
    verifyTotp: (...a: Parameters<typeof real.verifyTotp>) => {
      counters.totp++;
      return real.verifyTotp(...a);
    },
  };
});

const { db } = await import("@/lib/db");
// Platform-admin tables are not granted to the app role (migration 0084).
const { getAdminDb: adminDb } = await import("@/lib/admin/db");
const { redis } = await import("@/lib/redis");
const { rateLimit, rateLimitReserve } = await import("@/lib/ratelimit");
const { reserveLoginAttempt } = await import("@/lib/auth-throttle");
await import("@/lib/auth"); // registers the Credentials provider (H.cfg)
const nativeLogin = await import("@/app/api/v1/auth/login/route");
const adminLogin = await import("@/app/api/admin/auth/login/route");
const { issueTwoFactorChallenge, redeemTwoFactorChallenge } = await import("@/lib/api/native-login");
const F = await import("./_auth-fixtures");
const { sealTotpSecret } = await import("@/lib/totp-secret");
const { wrongCode, totpCode } = await import("./_totp");
const { wipeOwnRateLimitKeys } = await import("./_rl-cleanup");

const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
let fx: Awaited<ReturnType<typeof F.makeTenant>>;
let ADMIN_EMAIL = "";
let ADMIN_ID = "";

async function wipe(): Promise<void> {
  // Only this suite's own buckets (never other processes' state).
  await wipeOwnRateLimitKeys([
    fx?.slug,
    fx?.ownerId,
    fx?.tenantId,
    ADMIN_EMAIL,
    ADMIN_ID,
    "t.burst:",
    "t.fc:",
    "t.fo:",
    "victim@x.test",
    ":10.77.",
    ...["10.1.1.1", "10.1.1.2", "10.1.1.3", "10.2.2.2", "10.3.3.3", "10.4.4.4", "10.66.0.1", "10.9.9.9"].map(
      (ip) => `:${ip}`,
    ),
  ]);
}

beforeAll(async () => {
  if (!redis) throw new Error("this suite needs Redis (REDIS_URL)");
  fx = await F.makeTenant("thr");
  ADMIN_EMAIL = `thr-admin-${Date.now()}@fixture.test`;
  const hash = await bcrypt.hash(F.PASSWORD, 4);
  await adminDb().execute(sql`
    INSERT INTO admins (email, password_hash, display_name, role, must_rotate)
    VALUES (${ADMIN_EMAIL}, ${hash}, 'Thr', 'ops_admin', false)
  `);
  const [adm] = await F.rows<{ id: string }>(
    adminDb().execute(sql`SELECT id::text AS id FROM admins WHERE email = ${ADMIN_EMAIL}`),
  );
  ADMIN_ID = adm.id;
}, 60_000);

afterAll(async () => {
  await F.dropTenant(fx.tenantId);
  await adminDb().execute(sql`DELETE FROM admins WHERE email = ${ADMIN_EMAIL}`).catch(() => {});
  await wipe();
}, 60_000);

beforeEach(async () => {
  await wipe();
  counters.bcrypt = 0;
  counters.totp = 0;
  H.headers = {};
});

function nativeReq(identifier: string, password: string, ip: string) {
  H.headers = { "x-forwarded-for": ip };
  return nativeLogin.POST(
    new Request("http://localhost/api/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify({ identifier, password }),
    }),
  );
}

describe("rateLimitReserve — atomic under concurrency", () => {
  it("50 concurrent reservations against limit 5 admit exactly 5; release frees a slot", async () => {
    const results = await Promise.all(
      Array.from({ length: 50 }, () => rateLimitReserve("t.burst", "id", { limit: 5, windowSec: 60 })),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(5);
    await results.find((r) => r.ok)!.release();
    expect((await rateLimitReserve("t.burst", "id", { limit: 5, windowSec: 60 })).ok).toBe(true);
    expect((await rateLimitReserve("t.burst", "id", { limit: 5, windowSec: 60 })).ok).toBe(false);
  });
});

describe("SEC-23 — fail closed for auth limiters on a Redis error", () => {
  it("failClosed refuses, an ordinary limiter still admits", async () => {
    const spy = vi.spyOn(redis!, "eval").mockRejectedValue(new Error("redis down"));
    try {
      expect((await rateLimit("t.fc", "x", { limit: 5, windowSec: 60, failClosed: true })).ok).toBe(false);
      expect((await rateLimit("t.fo", "x", { limit: 5, windowSec: 60 })).ok).toBe(true);
      expect((await reserveLoginAttempt("victim@x.test", "10.9.9.9", 30)).ok).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("SEC-15 — native login burst", () => {
  it("30 parallel wrong passwords: at most 5 bcrypt evaluations, the rest 429", async () => {
    const res = await Promise.all(
      Array.from({ length: 30 }, (_, i) => nativeReq(fx.ownerEmail, `wrong-${i}-pass`, "10.1.1.1")),
    );
    const codes = res.map((r) => r.status);
    expect(codes.filter((c) => c === 401)).toHaveLength(5);
    expect(codes.filter((c) => c === 429)).toHaveLength(25);
    expect(counters.bcrypt).toBe(5);
  });

  it("a correct password releases its slots — five good logins never lock the account", async () => {
    for (let i = 0; i < 7; i++) {
      const r = await nativeReq(fx.ownerEmail, F.PASSWORD, "10.1.1.2");
      expect(r.status).toBe(200);
    }
  });

  it("an attacker's IP exhausting (account, IP) does not lock the owner out from another IP", async () => {
    await Promise.all(
      Array.from({ length: 10 }, (_, i) => nativeReq(fx.ownerEmail, `bad-${i}-pass`, "10.66.0.1")),
    );
    expect((await nativeReq(fx.ownerEmail, "bad-again-pass", "10.66.0.1")).status).toBe(429);
    expect((await nativeReq(fx.ownerEmail, F.PASSWORD, "10.1.1.3")).status).toBe(200);
  });

  it("the per-account ceiling bounds a distributed attack (many IPs)", async () => {
    const res = await Promise.all(
      Array.from({ length: 40 }, (_, i) => nativeReq(fx.ownerEmail, `d-${i}-pass`, `10.77.${i}.1`)),
    );
    expect(res.filter((r) => r.status === 401).length).toBeLessThanOrEqual(30);
    expect(counters.bcrypt).toBeLessThanOrEqual(30);
  }, 180_000);
});

describe("SEC-15 — web credentials authorize() burst", () => {
  it("30 parallel wrong passwords: at most 5 bcrypt evaluations", async () => {
    const authorize = H.cfg!.providers[0]!.authorize;
    const req = new Request("http://localhost/api/auth/callback/credentials", {
      headers: { "x-forwarded-for": "10.2.2.2" },
    });
    const res = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        authorize({ email: fx.ownerEmail, password: `wrong-${i}-pass` }, req),
      ),
    );
    expect(res.every((r) => r === null)).toBe(true);
    expect(counters.bcrypt).toBe(5);
  });
});

describe("SEC-15 / F-05 — native 2FA per-user budget", () => {
  it("parallel wrong codes across many fresh challenges: at most 5 TOTP checks per user", async () => {
    await db.execute(sql`
      UPDATE users SET totp_secret = ${sealTotpSecret(SECRET)}, totp_enabled_at = now() WHERE id = ${fx.ownerId}
    `);
    const challenges = await Promise.all(
      Array.from({ length: 12 }, () => issueTwoFactorChallenge(fx.ownerId, fx.tenantId)),
    );
    const bad = wrongCode(SECRET);
    await Promise.all(challenges.flatMap((c) => [redeemTwoFactorChallenge(c, bad), redeemTwoFactorChallenge(c, bad)]));
    expect(counters.totp).toBeLessThanOrEqual(5);
    // …and the budget is per USER: a fresh challenge with the RIGHT code is
    // still refused until the window passes.
    const fresh = await issueTwoFactorChallenge(fx.ownerId, fx.tenantId);
    expect((await redeemTwoFactorChallenge(fresh, totpCode(SECRET))).ok).toBe(false);
    await db.execute(sql`UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL WHERE id = ${fx.ownerId}`);
  });

  it("a challenge is single-use even when redeemed concurrently with the right code", async () => {
    await db.execute(sql`
      UPDATE users SET totp_secret = ${sealTotpSecret(SECRET)}, totp_enabled_at = now() WHERE id = ${fx.ownerId}
    `);
    const c = await issueTwoFactorChallenge(fx.ownerId, fx.tenantId);
    const code = totpCode(SECRET);
    const res = await Promise.all(Array.from({ length: 5 }, () => redeemTwoFactorChallenge(c, code)));
    expect(res.filter((r) => r.ok)).toHaveLength(1);
    await db.execute(sql`UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL WHERE id = ${fx.ownerId}`);
  });
});

describe("SEC-22 — admin login: per-IP / per-account buckets, no global lockout", () => {
  function adminReq(email: string, password: string, ip: string) {
    return adminLogin.POST(
      new Request("http://localhost/api/admin/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": ip },
        body: JSON.stringify({ email, password }),
      }) as never,
    );
  }

  it("an anonymous flood from many IPs against other emails does not lock a real admin out", async () => {
    // More attempts than the old GLOBAL bucket allowed per 5 minutes (30).
    await Promise.all(
      Array.from({ length: 35 }, (_, i) => adminReq(`nobody${i}@x.test`, "guess", `10.88.${i}.9`)),
    );
    const r = await adminReq(ADMIN_EMAIL, F.PASSWORD, "10.3.3.3");
    expect(r.status).toBe(200);
  }, 180_000);

  it("20 parallel wrong passwords from one IP: at most 5 evaluated", async () => {
    const res = await Promise.all(
      Array.from({ length: 20 }, (_, i) => adminReq(ADMIN_EMAIL, `nope-${i}`, "10.4.4.4")),
    );
    expect(res.filter((r) => r.status === 401)).toHaveLength(5);
    expect(counters.bcrypt).toBe(5);
  }, 120_000);
});
