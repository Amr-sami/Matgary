/**
 * SEC-21 / SEC-22 / SEC-28 / informational — account-security hardening.
 *
 *   - 2FA enrolment re-authenticates (current password) and never overwrites
 *     an existing enrolment; secrets are sealed at rest and legacy plaintext
 *     rows keep working and are re-sealed on use.
 *   - Platform-admin sessions are stored hashed; a password-only login opens
 *     a session that only the MFA enrolment endpoints accept; enrolment
 *     verifies it; afterwards the login demands the code.
 *   - /api/demo/exit refuses cross-site requests.
 *
 * Real Postgres + Redis.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { sql } from "drizzle-orm";

process.env.AUTH_SECRET ??= "account-security-hardening-secret";

const H = vi.hoisted(() => ({
  headers: {} as Record<string, string>,
  cookies: {} as Record<string, string>,
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(H.headers),
  cookies: async () => ({
    get: (name: string) => (H.cookies[name] ? { name, value: H.cookies[name] } : undefined),
    set: () => {},
    delete: () => {},
  }),
}));
vi.mock("next-auth", () => ({
  default: () => ({ handlers: {}, signIn: async () => {}, signOut: async () => {}, auth: async () => null }),
}));
vi.mock("next-auth/providers/credentials", () => ({ default: (c: unknown) => c }));
vi.mock("@auth/drizzle-adapter", () => ({ DrizzleAdapter: () => ({}) }));

const { db } = await import("@/lib/db");
// Platform-admin tables are not granted to the app role (migration 0084).
const { getAdminDb: adminDb } = await import("@/lib/admin/db");
const { redis } = await import("@/lib/redis");
const F = await import("./_auth-fixtures");
const { wipeOwnRateLimitKeys } = await import("./_rl-cleanup");
const { totpCode, wrongCode } = await import("./_totp");
const { verifyAndEnable, verifySecondFactor } = await import("@/lib/repo/account-security");
const { startEnrollment } = await import("@/lib/repo/account-security");
const { isLegacyTotpSecret } = await import("@/lib/totp-secret");
const { globalKey } = await import("@/lib/cache");
const adminLogin = await import("@/app/api/admin/auth/login/route");
const mfaStart = await import("@/app/api/admin/auth/mfa/start/route");
const mfaEnable = await import("@/app/api/admin/auth/mfa/enable/route");
const { requireAdmin } = await import("@/lib/admin/permissions");
const { ADMIN_SESSION_COOKIE, hashSessionToken } = await import("@/lib/admin/session");
const { isSameOriginPost } = await import("@/lib/url-safe");

let fx: Awaited<ReturnType<typeof F.makeTenant>>;
const ADMIN_EMAIL = `harden-admin-${Date.now()}@fixture.test`;
let ADMIN_ID = "";

beforeAll(async () => {
  if (!redis) throw new Error("needs Redis");
  fx = await F.makeTenant("harden");
  await adminDb().execute(sql`
    INSERT INTO admins (email, password_hash, display_name, role, must_rotate)
    VALUES (${ADMIN_EMAIL}, ${await bcrypt.hash(F.PASSWORD, 4)}, 'Harden', 'super_admin', false)
  `);
  const [adm] = await F.rows<{ id: string }>(
    adminDb().execute(sql`SELECT id::text AS id FROM admins WHERE email = ${ADMIN_EMAIL}`),
  );
  ADMIN_ID = adm.id;
}, 60_000);

afterAll(async () => {
  await F.dropTenant(fx.tenantId);
  await adminDb().execute(sql`DELETE FROM admins WHERE email = ${ADMIN_EMAIL}`).catch(() => {});
}, 60_000);

beforeEach(async () => {
  // Only this suite's own buckets (never other processes' state).
  await wipeOwnRateLimitKeys([fx?.slug, fx?.ownerId, fx?.tenantId, ADMIN_EMAIL, ADMIN_ID, ":10.5.5."]);
  H.headers = {};
  H.cookies = {};
});

const nowSec = () => Math.floor(Date.now() / 1000);

async function userTotp(userId: string) {
  const [r] = await F.rows<{ totp_secret: string | null; totp_enabled_at: Date | null }>(
    db.execute(sql`SELECT totp_secret, totp_enabled_at FROM users WHERE id = ${userId}`),
  );
  return r;
}

describe("SEC-21 — 2FA enrolment needs the current password", () => {
  it("wrong password → BAD_PASSWORD, nothing written", async () => {
    const { secret } = await startEnrollment(fx.ownerEmail);
    await expect(verifyAndEnable(fx.ownerId, secret, totpCode(secret), "not-the-password")).rejects.toThrow(
      "BAD_PASSWORD",
    );
    expect((await userTotp(fx.ownerId)).totp_enabled_at).toBeNull();
  });

  it("right password + code → enabled, secret sealed at rest; re-enrolment over it is refused", async () => {
    const { secret } = await startEnrollment(fx.ownerEmail);
    // L-A2 — every accepted code consumes its time step, so each step below
    // uses a newer one (the ±1 window allows previous / current / next).
    const res = await verifyAndEnable(fx.ownerId, secret, totpCode(secret, nowSec() - 30), F.PASSWORD);
    expect(res.recoveryCodes.length).toBeGreaterThan(0);
    const row = await userTotp(fx.ownerId);
    expect(row.totp_enabled_at).not.toBeNull();
    expect(row.totp_secret!.startsWith("v1:")).toBe(true);
    expect(row.totp_secret).not.toContain(secret);
    // The sealed secret still verifies — once per time step (L-A2).
    expect(await verifySecondFactor(fx.ownerId, totpCode(secret))).toBe(true);
    expect(await verifySecondFactor(fx.ownerId, totpCode(secret))).toBe(false);
    expect(await verifySecondFactor(fx.ownerId, totpCode(secret, nowSec() - 30))).toBe(false);
    expect(await verifySecondFactor(fx.ownerId, wrongCode(secret))).toBe(false);

    const attacker = await startEnrollment(fx.ownerEmail);
    await expect(
      verifyAndEnable(fx.ownerId, attacker.secret, totpCode(attacker.secret), F.PASSWORD),
    ).rejects.toThrow("ALREADY_ENABLED");
  });

  it("a legacy plaintext secret keeps working and is re-sealed on first use", async () => {
    const LEGACY = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
    await db.execute(sql`UPDATE users SET totp_secret = ${LEGACY}, totp_enabled_at = now() WHERE id = ${fx.ownerId}`);
    expect(isLegacyTotpSecret((await userTotp(fx.ownerId)).totp_secret)).toBe(true);
    // The previous test already consumed the current step for this user.
    expect(await verifySecondFactor(fx.ownerId, totpCode(LEGACY, nowSec() + 30))).toBe(true);
    expect(isLegacyTotpSecret((await userTotp(fx.ownerId)).totp_secret)).toBe(false);
    // A fresh step window (as 30 s later): the re-sealed secret still works.
    await redis!.del(globalKey("totp", "step", `user:${fx.ownerId}`));
    expect(await verifySecondFactor(fx.ownerId, totpCode(LEGACY))).toBe(true);
    await db.execute(sql`UPDATE users SET totp_secret = NULL, totp_enabled_at = NULL WHERE id = ${fx.ownerId}`);
  });
});

describe("SEC-22 — platform admin: hashed sessions, mandatory MFA", () => {
  async function login(body: Record<string, unknown>, ip = "10.5.5.5") {
    const res = await adminLogin.POST(
      new Request("http://localhost/api/admin/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": ip },
        body: JSON.stringify(body),
      }) as never,
    );
    const set = res.headers.get("set-cookie") ?? "";
    const m = new RegExp(`${ADMIN_SESSION_COOKIE}=([^;]+)`).exec(set);
    return { res, token: m?.[1] ?? null, json: (await res.json()) as Record<string, unknown> };
  }

  it("enrolment flow: password-only session is walled → enrol → verified; later logins need the code", async () => {
    const first = await login({ email: ADMIN_EMAIL, password: F.PASSWORD });
    expect(first.res.status).toBe(200);
    expect(first.json.mfaEnrollmentRequired).toBe(true);
    expect(first.json.redirectTo).toBe("/admin/account/mfa");
    const token = first.token!;

    // Stored hashed, never the cookie value.
    const stored = await F.rows<{ session_token: string }>(
      adminDb().execute(sql`
        SELECT s.session_token FROM admin_sessions s JOIN admins a ON a.id = s.admin_id
         WHERE a.email = ${ADMIN_EMAIL}
      `),
    );
    expect(stored.map((r) => r.session_token)).toContain(hashSessionToken(token));
    expect(stored.map((r) => r.session_token)).not.toContain(token);

    // Every admin API is walled for this session…
    H.cookies = { [ADMIN_SESSION_COOKIE]: token };
    const walled = await requireAdmin();
    expect(walled.ok).toBe(false);
    if (!walled.ok) expect(walled.reason).toBe("MFA_REQUIRED");

    // …except enrolment, which (M-7) needs a one-time code issued out of band.
    const { issueAdminMfaEnrollmentCode } = await import("@/lib/admin/mfa-enrollment-codes");
    const { code: enrollmentCode } = await issueAdminMfaEnrollmentCode({
      targetAdminId: ADMIN_ID,
      issuerAdminId: null,
      via: "cli",
    });
    const startReq = (c: string) =>
      new Request("http://localhost/x", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ enrollmentCode: c }),
      }) as never;
    const start = await mfaStart.POST(startReq(enrollmentCode));
    expect(start.status).toBe(200);
    const { secret } = (await start.json()) as { secret: string };
    const bad = await mfaEnable.POST(
      new Request("http://localhost/x", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: wrongCode(secret) }),
      }) as never,
    );
    expect(bad.status).toBe(400);
    const ok = await mfaEnable.POST(
      new Request("http://localhost/x", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: totpCode(secret, nowSec() - 30) }),
      }) as never,
    );
    expect(ok.status).toBe(200);
    expect((await requireAdmin()).ok).toBe(true);

    // A second enrolment over the top is refused.
    const again = await mfaStart.POST(startReq(enrollmentCode));
    expect(again.status).toBe(409);

    // Next login: the password alone is not enough.
    H.cookies = {};
    const noCode = await login({ email: ADMIN_EMAIL, password: F.PASSWORD }, "10.5.5.6");
    expect(noCode.res.status).toBe(401);
    expect(noCode.json.error).toBe("TOTP_REQUIRED");
    expect(noCode.token).toBeNull();
    const wrong = await login({ email: ADMIN_EMAIL, password: F.PASSWORD, totp: wrongCode(secret) }, "10.5.5.6");
    expect(wrong.res.status).toBe(401);
    expect(wrong.token).toBeNull();
    const good = await login({ email: ADMIN_EMAIL, password: F.PASSWORD, totp: totpCode(secret) }, "10.5.5.6");
    expect(good.res.status).toBe(200);
    // L-A2 — the same code (and the older enrolment one) cannot be replayed.
    const replay = await login({ email: ADMIN_EMAIL, password: F.PASSWORD, totp: totpCode(secret) }, "10.5.5.7");
    expect(replay.res.status).toBe(401);
    expect(replay.json.error).toBe("INVALID_TOTP");
    expect(replay.token).toBeNull();
    expect(good.json.redirectTo).toBe("/admin");
    H.cookies = { [ADMIN_SESSION_COOKIE]: good.token! };
    expect((await requireAdmin()).ok).toBe(true);
  });

  it("the 0080 migration hashes raw tokens in place and is idempotent", async () => {
    const raw = "raw-token-" + Date.now();
    const [a] = await F.rows<{ id: string }>(adminDb().execute(sql`SELECT id::text AS id FROM admins WHERE email = ${ADMIN_EMAIL}`));
    await adminDb().execute(sql`
      INSERT INTO admin_sessions (admin_id, session_token, expires_at) VALUES (${a.id}, ${raw}, now() + interval '1 hour')
    `);
    const migration = sql.raw(`
      UPDATE "admin_sessions"
         SET "session_token" = encode(sha256(convert_to("session_token", 'UTF8')), 'hex')
       WHERE "session_token" !~ '^[0-9a-f]{64}$'
    `);
    await adminDb().execute(migration);
    await adminDb().execute(migration);
    const rowsAfter = await F.rows<{ n: number }>(
      adminDb().execute(sql`SELECT count(*)::int AS n FROM admin_sessions WHERE session_token = ${hashSessionToken(raw)}`),
    );
    expect(rowsAfter[0].n).toBe(1);
  });
});

describe("SEC-28 — demo exit refuses cross-site requests", () => {
  const req = (h: Record<string, string>) => ({ headers: new Headers(h), url: "http://localhost/api/demo/exit" });
  it("same-origin form POST passes; cross-site, missing-origin and forged-origin requests fail", () => {
    process.env.NEXT_PUBLIC_APP_URL ??= "http://localhost";
    const origin = process.env.NEXT_PUBLIC_APP_URL!.replace(/\/+$/, "");
    expect(isSameOriginPost(req({ "sec-fetch-site": "same-origin" }))).toBe(true);
    expect(isSameOriginPost(req({ "sec-fetch-site": "cross-site" }))).toBe(false);
    expect(isSameOriginPost(req({ "sec-fetch-site": "same-site" }))).toBe(false);
    expect(isSameOriginPost(req({ origin }))).toBe(true);
    expect(isSameOriginPost(req({ origin: "https://evil.example" }))).toBe(false);
    expect(isSameOriginPost(req({}))).toBe(false);
  });

  it("the route exports POST only (GET logout-CSRF gone)", async () => {
    const mod = await import("@/app/api/demo/exit/route");
    expect("GET" in mod).toBe(false);
    expect(typeof mod.POST).toBe("function");
  });
});
