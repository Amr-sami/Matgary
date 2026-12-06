/**
 * SEC-02 / SEC-14 / SEC-21 — EXISTING sessions stop working after every
 * credential / membership / permission / suspension change.
 *
 * Real Postgres + real Redis (the isolated test DB). Each case:
 *   1. builds a tenant through the real signup path and real staff;
 *   2. opens BOTH kinds of session the app hands out, BEFORE the change:
 *        - web: the Auth.js JWT claims as the jwt callback wrote them at
 *          sign-in, replayed FROZEN on every request (auth() never rewrites
 *          the cookie) through the REAL lib/auth jwt callback and the REAL
 *          lib/auth.config session callback;
 *        - native: a real signed access token bound to a real auth_devices
 *          row;
 *   3. proves both work (200-equivalent: requireTenant ok);
 *   4. performs the change through the production code path;
 *   5. asserts both are refused on the very next request, for reads AND
 *      writes, and that native refresh rows are tombstoned where relevant.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

process.env.AUTH_SECRET ??= "session-revocation-existing-test-secret";

const H = vi.hoisted(() => ({
  headers: {} as Record<string, string>,
  cookieToken: null as null | Record<string, unknown>,
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(H.headers),
  cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
}));

// Auth.js itself cannot load under Vitest. Stand in for it with the smallest
// faithful model of `auth()` with no arguments: decode the (frozen) cookie,
// run the configured jwt callback, then the session callback. The callbacks
// are the REAL ones from lib/auth.ts + lib/auth.config.ts.
vi.mock("next-auth", () => ({
  default: (cfg: {
    callbacks: {
      jwt: (a: { token: Record<string, unknown> }) => Promise<Record<string, unknown>>;
      session: (a: { session: unknown; token: Record<string, unknown> }) => unknown;
    };
  }) => ({
    handlers: {},
    signIn: async () => {},
    signOut: async () => {},
    auth: async () => {
      if (!H.cookieToken) return null;
      const token = await cfg.callbacks.jwt({ token: structuredClone(H.cookieToken) });
      return cfg.callbacks.session({ session: { user: {}, expires: "" }, token }) ?? null;
    },
  }),
}));
vi.mock("next-auth/providers/credentials", () => ({ default: (c: unknown) => c }));
vi.mock("@auth/drizzle-adapter", () => ({ DrizzleAdapter: () => ({}) }));

const { db } = await import("@/lib/db");
// Platform-admin tables are not granted to the app role (migration 0084).
const { getAdminDb: adminDb } = await import("@/lib/admin/db");
const { redis } = await import("@/lib/redis");
const { requireTenant } = await import("@/lib/api/auth-helpers");
const { suspendTenant, unsuspendTenant, resetOwnerPassword } = await import(
  "@/lib/admin/tenant-actions"
);
const { removeTeamMember, resetMemberPassword, updateMemberPermissions } = await import(
  "@/lib/repo/team"
);
const { bumpTokenVersion, disable2fa } = await import("@/lib/repo/account-security");
const { mintResetTokenForUser, consumeResetToken } = await import("@/lib/repo/password-reset");
const F = await import("./_auth-fixtures");

type Who = { cookie: Record<string, unknown>; bearer: string; deviceId: string };

async function sessionsFor(userId: string): Promise<Who> {
  const cookie = await F.cookieClaims(userId);
  const n = await F.nativeSession(userId);
  return { cookie, bearer: n.bearer, deviceId: n.deviceId };
}

async function viaCookie(who: Who, method: "GET" | "POST" = "GET") {
  H.cookieToken = who.cookie;
  H.headers = { "x-matgary-method": method };
  return requireTenant();
}

async function viaBearer(who: Who, method: "GET" | "POST" = "GET") {
  H.cookieToken = null;
  H.headers = { authorization: who.bearer, "x-matgary-method": method };
  return requireTenant();
}

async function status(r: Awaited<ReturnType<typeof requireTenant>>) {
  if (r.ok) return { status: 200, error: null as string | null };
  const body = (await r.response.json()) as { error?: string };
  return { status: r.response.status, error: body.error ?? null };
}

async function expectBoth(who: Who, expected: { status: number; error?: string }) {
  for (const method of ["GET", "POST"] as const) {
    const c = await status(await viaCookie(who, method));
    const b = await status(await viaBearer(who, method));
    expect({ via: "cookie", method, ...c }).toMatchObject({ via: "cookie", method, status: expected.status });
    expect({ via: "bearer", method, ...b }).toMatchObject({ via: "bearer", method, status: expected.status });
    if (expected.error) {
      expect(b.error).toBe(expected.error);
    }
  }
}

let ADMIN_ID = "";
const created: string[] = [];

beforeAll(async () => {
  if (!redis) throw new Error("this suite needs Redis (REDIS_URL)");
  const [a] = await F.rows<{ id: string }>(
    adminDb().execute(sql`
      INSERT INTO admins (email, password_hash, display_name, role, must_rotate)
      VALUES (${`rev-admin-${Date.now()}@fixture.test`}, 'x', 'Rev Admin', 'super_admin', false)
      RETURNING id::text AS id
    `),
  );
  ADMIN_ID = a.id;
});

afterAll(async () => {
  for (const t of created) await F.dropTenant(t);
  await adminDb().execute(sql`DELETE FROM admins WHERE id = ${ADMIN_ID}`).catch(() => {});
}, 120_000);

beforeEach(() => {
  H.cookieToken = null;
  H.headers = {};
});

async function tenant(prefix: string) {
  const f = await F.makeTenant(prefix);
  created.push(f.tenantId);
  return f;
}

describe("SEC-02 — store suspension stops existing sessions on both transports", () => {
  it("owner + staff cookie and bearer: 200 before, 403 TENANT_SUSPENDED on reads and writes after, 200 after unsuspend", async () => {
    const f = await tenant("rev-susp");
    const staff = await F.makeStaff(f, ["record_sales", "view_sales"]);
    const owner = await sessionsFor(f.ownerId);
    const cashier = await sessionsFor(staff.userId);
    await expectBoth(owner, { status: 200 });
    await expectBoth(cashier, { status: 200 });

    await suspendTenant(ADMIN_ID, f.tenantId, "security regression test", { ip: null, userAgent: null });

    await expectBoth(owner, { status: 403, error: "TENANT_SUSPENDED" });
    await expectBoth(cashier, { status: 403, error: "TENANT_SUSPENDED" });
    // The frozen cookie claim still says "active" — the server ignored it.
    expect(owner.cookie.tenantSuspendedAt).toBeNull();

    await unsuspendTenant(ADMIN_ID, f.tenantId, { ip: null, userAgent: null });
    await expectBoth(owner, { status: 200 });
  });
});

describe("SEC-14 — membership and credential changes revoke existing sessions", () => {
  it("staff removed → 401 on cookie and bearer", async () => {
    const f = await tenant("rev-remove");
    const staff = await F.makeStaff(f, ["record_sales"]);
    const s = await sessionsFor(staff.userId);
    await expectBoth(s, { status: 200 });
    await removeTeamMember(f.tenantId, staff.userId);
    await expectBoth(s, { status: 401 });
  });

  it("permission removed (demotion) → every session revoked; native refresh row tombstoned", async () => {
    const f = await tenant("rev-demote");
    const staff = await F.makeStaff(f, ["record_sales", "manage_team", "view_financials"]);
    const s = await sessionsFor(staff.userId);
    await expectBoth(s, { status: 200 });
    await updateMemberPermissions(f.tenantId, staff.userId, { permissions: ["record_sales"] });
    await expectBoth(s, { status: 401 });
    expect(await F.deviceRevoked(s.deviceId)).toBe(true);
  });

  it("permission granted → sessions keep working and carry the NEW set from the DB, not the token", async () => {
    const f = await tenant("rev-grant");
    const staff = await F.makeStaff(f, ["record_sales"]);
    const s = await sessionsFor(staff.userId);
    await updateMemberPermissions(f.tenantId, staff.userId, {
      permissions: ["record_sales", "view_customers"],
    });
    const c = await viaCookie(s);
    const b = await viaBearer(s);
    expect(c.ok && c.ctx.permissions).toEqual(["record_sales", "view_customers"]);
    expect(b.ok && b.ctx.permissions).toEqual(["record_sales", "view_customers"]);
  });

  it("bearer authorization ignores permissions baked into the token", async () => {
    const f = await tenant("rev-claims");
    const staff = await F.makeStaff(f, ["record_sales"]);
    const s = await sessionsFor(staff.userId);
    // Same tv, so the session is not revoked — but the DB is the authority.
    await (await import("@/lib/db")).withTenant(f.tenantId, (tx) => tx.execute(sql`UPDATE tenant_members SET permissions = '{view_sales}' WHERE user_id = ${staff.userId}`));
    const { bustUserContextCache } = await import("@/lib/session-revocation");
    await bustUserContextCache(staff.userId);
    const b = await viaBearer(s);
    expect(b.ok && b.ctx.permissions).toEqual(["view_sales"]);
  });

  it("owner resets a staff password → cookie + bearer 401, device tombstoned", async () => {
    const f = await tenant("rev-ownreset");
    const staff = await F.makeStaff(f, ["record_sales"]);
    const s = await sessionsFor(staff.userId);
    await expectBoth(s, { status: 200 });
    await resetMemberPassword(f.tenantId, staff.userId, "New-Pass-4567");
    await expectBoth(s, { status: 401 });
    expect(await F.deviceRevoked(s.deviceId)).toBe(true);
  });

  it("password reset completion (emailed link / code) → 401 everywhere", async () => {
    const f = await tenant("rev-pwreset");
    const s = await sessionsFor(f.ownerId);
    await expectBoth(s, { status: 200 });
    const raw = await mintResetTokenForUser(f.ownerId, f.ownerEmail);
    expect(raw).toBeTruthy();
    const r = await consumeResetToken(raw!, "Brand-New-Pass-99");
    expect(r.ok).toBe(true);
    await expectBoth(s, { status: 401 });
    expect(await F.deviceRevoked(s.deviceId)).toBe(true);
    // Single use.
    expect((await consumeResetToken(raw!, "Another-Pass-99")).ok).toBe(false);
  });

  it("platform admin resets the owner password → 401 everywhere", async () => {
    const f = await tenant("rev-adminreset");
    const s = await sessionsFor(f.ownerId);
    await expectBoth(s, { status: 200 });
    await resetOwnerPassword(ADMIN_ID, f.tenantId, { ip: null, userAgent: null });
    await expectBoth(s, { status: 401 });
  });

  it("revoke-all / own password change (bumpTokenVersion) → 401 everywhere", async () => {
    const f = await tenant("rev-bump");
    const s = await sessionsFor(f.ownerId);
    await expectBoth(s, { status: 200 });
    await bumpTokenVersion(f.ownerId);
    await expectBoth(s, { status: 401 });
    expect(await F.deviceRevoked(s.deviceId)).toBe(true);
  });

  it("2FA disable (a credential change) → 401 everywhere", async () => {
    const f = await tenant("rev-2fa");
    // Enrol directly (sealed secret), then open sessions, then disable.
    const { sealTotpSecret } = await import("@/lib/totp-secret");
    const SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
    await db.execute(sql`
      UPDATE users SET totp_secret = ${sealTotpSecret(SECRET)}, totp_enabled_at = now() WHERE id = ${f.ownerId}
    `);
    const s = await sessionsFor(f.ownerId);
    await expectBoth(s, { status: 200 });
    const { totpCode } = await import("./_totp");
    await disable2fa(f.ownerId, F.PASSWORD, totpCode(SECRET));
    await expectBoth(s, { status: 401 });
  });
});

describe("SEC-21 — impersonation sessions are read-only and die on exit", () => {
  it("GET passes, POST is 403 IMPERSONATION_READ_ONLY, and after exit the cookie is dead", async () => {
    const f = await tenant("rev-imp");
    const sessionId = `imp-${Date.now()}`;
    const now = Date.now();
    const { globalKey } = await import("@/lib/cache");
    const key = `${globalKey("impersonation", "session")}:${sessionId}`;
    await redis!.set(key, JSON.stringify({ tenantId: f.tenantId, adminId: ADMIN_ID }), "EX", 600);
    const cookie = {
      ...(await F.cookieClaims(f.ownerId)),
      impersonationAdminId: ADMIN_ID,
      impersonationAdminEmail: "admin@fixture.test",
      impersonationSessionId: sessionId,
      impersonationStartedAt: now,
      impersonationExpiresAt: now + 10 * 60_000,
    };
    const who = { cookie, bearer: "", deviceId: "" };
    expect((await status(await viaCookie(who, "GET"))).status).toBe(200);
    const w = await status(await viaCookie(who, "POST"));
    expect(w).toEqual({ status: 403, error: "IMPERSONATION_READ_ONLY" });

    // Account-security routes refuse impersonation outright, any method.
    const { forbidDuringImpersonation } = await import("@/lib/api/auth-helpers");
    H.cookieToken = cookie;
    H.headers = { "x-matgary-method": "GET" };
    expect((await forbidDuringImpersonation())?.status).toBe(403);

    // Admin exit deletes the server-side record → the copied cookie is dead.
    await redis!.del(key);
    expect((await status(await viaCookie(who, "GET"))).status).toBe(401);
  });

  it("an impersonation cookie past its cap is dead even if the record lingers", async () => {
    const f = await tenant("rev-impexp");
    const sessionId = `imp-exp-${Date.now()}`;
    const { globalKey } = await import("@/lib/cache");
    await redis!.set(`${globalKey("impersonation", "session")}:${sessionId}`, "{}", "EX", 600);
    const cookie = {
      ...(await F.cookieClaims(f.ownerId)),
      impersonationAdminId: ADMIN_ID,
      impersonationSessionId: sessionId,
      impersonationStartedAt: Date.now() - 3_600_000,
      impersonationExpiresAt: Date.now() - 1000,
    };
    expect((await status(await viaCookie({ cookie, bearer: "", deviceId: "" }))).status).toBe(401);
  });
});
