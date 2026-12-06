/**
 * M-7 — platform-admin first MFA enrolment needs an out-of-band code.
 *
 *   - a password-only session cannot enrol without a code (no secret staged);
 *   - a wrong / other admin's / expired / revoked / used code is refused;
 *   - only an MFA-verified super_admin can issue (route), never for themselves
 *     or an enrolled / disabled admin; the code is stored hashed and audited
 *     without its value; a new code revokes the previous one;
 *   - the code is single use (consumed with the enrolment, atomically);
 *   - an admin password reset revokes outstanding codes;
 *   - the operator CLI path (issuer null) works for the first super_admin.
 * Real Postgres + Redis.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { sql } from "drizzle-orm";

process.env.AUTH_SECRET ??= "admin-mfa-enrollment-code-secret";

const H = vi.hoisted(() => ({ cookies: {} as Record<string, string> }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({}),
  cookies: async () => ({
    get: (name: string) => (H.cookies[name] ? { name, value: H.cookies[name] } : undefined),
    set: () => {},
    delete: () => {},
  }),
}));

const { getAdminDb } = await import("@/lib/admin/db");
const { redis } = await import("@/lib/redis");
const C = await import("@/lib/admin/mfa-enrollment-codes");
const { resetAdminPassword } = await import("@/lib/admin/admins");
const adminLogin = await import("@/app/api/admin/auth/login/route");
const mfaStart = await import("@/app/api/admin/auth/mfa/start/route");
const mfaEnable = await import("@/app/api/admin/auth/mfa/enable/route");
const issueRoute = await import("@/app/api/admin/admins/[id]/mfa-enrollment-code/route");
const { ADMIN_SESSION_COOKIE } = await import("@/lib/admin/session");
const { totpCode } = await import("./_totp");
const { wipeOwnRateLimitKeys } = await import("./_rl-cleanup");

const PW = "Fixture-Admin-Pass-123";
const TAG = `m7-${Date.now()}`;
const emails = {
  root: `${TAG}-root@fixture.test`,
  newbie: `${TAG}-newbie@fixture.test`,
  other: `${TAG}-other@fixture.test`,
  off: `${TAG}-off@fixture.test`,
};
const ids: Record<keyof typeof emails, string> = { root: "", newbie: "", other: "", off: "" };

function rows<T>(r: unknown): T[] {
  return (Array.isArray(r) ? r : ((r as { rows?: T[] }).rows ?? [])) as T[];
}

beforeAll(async () => {
  if (!redis) throw new Error("needs Redis");
  const hash = await bcrypt.hash(PW, 4);
  for (const [k, email] of Object.entries(emails) as Array<[keyof typeof emails, string]>) {
    const [r] = rows<{ id: string }>(
      await getAdminDb().execute(sql`
        INSERT INTO admins (email, password_hash, display_name, role, must_rotate, disabled_at)
        VALUES (${email}, ${hash}, ${k}, ${k === "root" ? "super_admin" : "ops_admin"}, false,
                ${k === "off" ? sql`now()` : sql`NULL`})
        RETURNING id::text AS id
      `),
    );
    ids[k] = r.id;
  }
}, 60_000);

afterAll(async () => {
  await wipeOwnRateLimitKeys([...Object.values(emails), ...Object.values(ids), ":10.71."]);
  const all = Object.values(ids);
  await getAdminDb().execute(sql`DELETE FROM admin_audit_log WHERE admin_id = ANY(${all}::uuid[])`).catch(() => {});
  for (const id of all) await getAdminDb().execute(sql`DELETE FROM admins WHERE id = ${id}::uuid`).catch(() => {});
}, 60_000);

beforeEach(async () => {
  H.cookies = {};
  await wipeOwnRateLimitKeys([...Object.values(emails), ...Object.values(ids), ":10.71."]);
});

async function login(email: string, totp?: string, ip = "10.71.0.1") {
  const res = await adminLogin.POST(
    new Request("http://localhost/api/admin/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify({ email, password: PW, ...(totp ? { totp } : {}) }),
    }) as never,
  );
  const m = new RegExp(`${ADMIN_SESSION_COOKIE}=([^;]+)`).exec(res.headers.get("set-cookie") ?? "");
  return { status: res.status, token: m?.[1] ?? null, json: (await res.json()) as Record<string, unknown> };
}

const post = (body: unknown) =>
  new Request("http://localhost/x", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as never;

async function enrol(email: string, enrollmentCode: string): Promise<{ secret: string; status: number }> {
  const s = await login(email);
  expect(s.status).toBe(200);
  H.cookies = { [ADMIN_SESSION_COOKIE]: s.token! };
  const start = await mfaStart.POST(post({ enrollmentCode }));
  if (start.status !== 200) return { secret: "", status: start.status };
  const { secret } = (await start.json()) as { secret: string };
  const en = await mfaEnable.POST(post({ code: totpCode(secret) }));
  return { secret, status: en.status };
}

let rootSecret = "";

describe("M-7 bootstrap: the first super_admin enrols with a CLI-issued code", () => {
  it("password-only session cannot start enrolment without a valid code", async () => {
    const s = await login(emails.root);
    H.cookies = { [ADMIN_SESSION_COOKIE]: s.token! };
    expect((await mfaStart.POST(post({}))).status).toBe(400);
    const bad = await mfaStart.POST(post({ enrollmentCode: "ABCD-EFGH-JKMN-PQRS-TUVW-XYZ2" }));
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toBe("INVALID_ENROLLMENT_CODE");
    // No secret was staged for this session: enable has nothing to commit.
    const en = await mfaEnable.POST(post({ code: "123456" }));
    expect(en.status).toBe(409);
    expect(((await en.json()) as { error: string }).error).toBe("NO_PENDING_ENROLLMENT");
    const audit = rows<{ n: number }>(
      await getAdminDb().execute(sql`
        SELECT count(*)::int AS n FROM admin_audit_log
         WHERE admin_id = ${ids.root}::uuid AND action = 'auth.mfa_enrollment_code_rejected'
      `),
    );
    expect(audit[0].n).toBeGreaterThanOrEqual(1);
  });

  it("CLI code (issuer null) → enrol → verified; code hashed, audited without its value", async () => {
    const { code, expiresAt } = await C.issueAdminMfaEnrollmentCode({
      targetAdminId: ids.root,
      issuerAdminId: null,
      via: "cli",
    });
    expect(code).toMatch(/^([A-HJKMNP-Z2-9]{4}-){5}[A-HJKMNP-Z2-9]{4}$/);
    expect(expiresAt.getTime() - Date.now()).toBeGreaterThan(55 * 60_000);
    const stored = rows<{ code_hash: string; issued_via: string }>(
      await getAdminDb().execute(sql`
        SELECT code_hash, issued_via FROM admin_mfa_enrollment_codes WHERE admin_id = ${ids.root}::uuid
      `),
    );
    expect(stored.map((r) => r.code_hash)).toContain(C.hashEnrollmentCode(code));
    expect(JSON.stringify(stored)).not.toContain(code.replace(/-/g, ""));
    const audit = rows<{ after: unknown }>(
      await getAdminDb().execute(sql`
        SELECT after_jsonb AS after FROM admin_audit_log
         WHERE target_id = ${ids.root}::uuid AND action = 'admin.mfa_enrollment_code_issued'
      `),
    );
    expect(audit.length).toBe(1);
    expect(JSON.stringify(audit)).not.toContain(code.replace(/-/g, ""));
    expect(JSON.stringify(audit)).not.toContain(code);

    // Lower-case / spaces are accepted (read aloud, typed on a phone).
    const r = await enrol(emails.root, code.toLowerCase().replace(/-/g, " "));
    expect(r.status).toBe(200);
    rootSecret = r.secret;
    const used = rows<{ used: boolean }>(
      await getAdminDb().execute(sql`
        SELECT (used_at IS NOT NULL) AS used FROM admin_mfa_enrollment_codes
         WHERE code_hash = ${C.hashEnrollmentCode(code)}
      `),
    );
    expect(used[0].used).toBe(true);
    // Refused once enrolled.
    await expect(
      C.issueAdminMfaEnrollmentCode({ targetAdminId: ids.root, issuerAdminId: null, via: "cli" }),
    ).rejects.toMatchObject({ code: "ALREADY_ENROLLED" });
  });
});

describe("M-7: a verified super_admin issues codes for other admins", () => {
  async function rootSession() {
    const s = await login(emails.root, totpCode(rootSecret, Math.floor(Date.now() / 1000) + 30));
    expect(s.status).toBe(200);
    return s.token!;
  }
  const issue = (id: string) =>
    issueRoute.POST(new Request("http://localhost/x", { method: "POST" }) as never, {
      params: Promise.resolve({ id }),
    });

  let rootToken = "";

  it("an unverified (password-only) session cannot issue; a non-super admin cannot issue", async () => {
    const pwOnly = await login(emails.newbie);
    H.cookies = { [ADMIN_SESSION_COOKIE]: pwOnly.token! };
    expect((await issue(ids.other)).status).toBe(403); // MFA wall
  });

  it("issue → newbie enrols with it once; reuse, other admin, self, disabled are refused", async () => {
    rootToken = await rootSession();
    H.cookies = { [ADMIN_SESSION_COOKIE]: rootToken };
    expect((await issue(ids.root)).status).toBe(409); // self (and enrolled)
    expect((await issue(ids.off)).status).toBe(409); // disabled
    const first = (await (await issue(ids.newbie)).json()) as { code: string };
    const res2 = await issue(ids.newbie);
    expect(res2.status).toBe(200);
    expect(res2.headers.get("cache-control")).toBe("no-store");
    const second = (await res2.json()) as { code: string };
    expect(second.code).not.toBe(first.code);

    // The first code was revoked by the second.
    expect((await enrol(emails.newbie, first.code)).status).toBe(400);
    // Another admin cannot use newbie's code.
    expect((await enrol(emails.other, second.code)).status).toBe(400);
    // Newbie enrols with the live one.
    expect((await enrol(emails.newbie, second.code)).status).toBe(200);
    // Single use.
    expect(await C.findLiveEnrollmentCode(ids.newbie, second.code)).toBeNull();
  });

  it("a code consumed between start and enable (race) fails the enrolment, nothing committed", async () => {
    H.cookies = { [ADMIN_SESSION_COOKIE]: rootToken };
    const { code } = (await (await issue(ids.other)).json()) as { code: string };
    const s = await login(emails.other);
    H.cookies = { [ADMIN_SESSION_COOKIE]: s.token! };
    const start = await mfaStart.POST(post({ enrollmentCode: code }));
    expect(start.status).toBe(200);
    const { secret } = (await start.json()) as { secret: string };
    await getAdminDb().execute(sql`
      UPDATE admin_mfa_enrollment_codes SET used_at = now() WHERE code_hash = ${C.hashEnrollmentCode(code)}
    `);
    const en = await mfaEnable.POST(post({ code: totpCode(secret) }));
    expect(en.status).toBe(409);
    expect(((await en.json()) as { error: string }).error).toBe("ENROLLMENT_CODE_EXPIRED");
    const [row] = rows<{ enrolled: boolean }>(
      await getAdminDb().execute(sql`SELECT (totp_enabled_at IS NOT NULL) AS enrolled FROM admins WHERE id = ${ids.other}::uuid`),
    );
    expect(row.enrolled).toBe(false);
  });

  it("an expired code is refused", async () => {
    const { code } = await C.issueAdminMfaEnrollmentCode({
      targetAdminId: ids.other,
      issuerAdminId: ids.root,
      via: "admin",
    });
    await getAdminDb().execute(sql`
      UPDATE admin_mfa_enrollment_codes SET expires_at = now() - interval '1 second'
       WHERE code_hash = ${C.hashEnrollmentCode(code)}
    `);
    expect(await C.findLiveEnrollmentCode(ids.other, code)).toBeNull();
    expect((await enrol(emails.other, code)).status).toBe(400);
  });

  it("an admin password reset revokes outstanding codes", async () => {
    const { code } = await C.issueAdminMfaEnrollmentCode({
      targetAdminId: ids.other,
      issuerAdminId: ids.root,
      via: "admin",
    });
    expect(await C.findLiveEnrollmentCode(ids.other, code)).not.toBeNull();
    await resetAdminPassword(ids.root, ids.other, { ip: null, userAgent: null });
    expect(await C.findLiveEnrollmentCode(ids.other, code)).toBeNull();
  });

  it("code guesses are budgeted per admin (fails closed)", async () => {
    for (let i = 0; i < 5; i++) expect((await C.gateEnrollmentCodeAttempt(ids.other)).ok).toBe(true);
    expect((await C.gateEnrollmentCodeAttempt(ids.other)).ok).toBe(false);
  });
});
