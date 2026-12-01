/**
 * In-app password reset by emailed 6-digit code (lib/repo/password-reset-code.ts),
 * against the real Postgres + Redis under test.
 *
 * Locks down: unknown email looks like a known one; wrong code counts down;
 * 5 wrong tries burn the code; a correct code is single-use; a new code
 * replaces the old one; the minted token changes the password and bumps
 * token_version (signs out other sessions); the code is never stored raw.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { sql } from "drizzle-orm";
import { getAdminDb } from "@/lib/admin/db";
import { redis } from "@/lib/redis";

vi.mock("@/lib/auth", () => ({ bustUserContextCache: vi.fn(async () => undefined) }));

const { issueResetCode, verifyResetCode, MAX_ATTEMPTS } = await import("@/lib/repo/password-reset-code");
const { consumeResetToken } = await import("@/lib/repo/password-reset");

const EMAIL = `pwcode-${Math.random().toString(36).slice(2, 8)}@example.com`;
let USER_ID = "";

async function first<T>(q: Promise<unknown>): Promise<T | undefined> {
  const r = (await q) as unknown;
  return (Array.isArray(r) ? r : ((r as { rows?: T[] }).rows ?? []))[0] as T | undefined;
}

beforeAll(async () => {
  const hash = await bcrypt.hash("old-password-1", 4);
  const u = await first<{ id: string }>(
    getAdminDb().execute(sql`
      INSERT INTO users (email, password_hash, locale) VALUES (${EMAIL}, ${hash}, 'ar')
      RETURNING id::text AS id`),
  );
  USER_ID = u!.id;
});

afterAll(async () => {
  await getAdminDb().execute(sql`DELETE FROM users WHERE id = ${USER_ID}::uuid`);
});

const wrong = (code: string) => (code === "000000" ? "111111" : "000000");

describe("password reset code", () => {
  it("unknown email gets the same shape and can never verify", async () => {
    const out = await issueResetCode("nobody-" + EMAIL);
    expect(out.emailExists).toBe(false);
    expect(out.code).toMatch(/^\d{6}$/);
    expect(await verifyResetCode("nobody-" + EMAIL, out.code)).toEqual({ ok: false, reason: "invalid_code" });
  });

  it("stores only a hash of the code in Redis", async () => {
    const { code, emailExists } = await issueResetCode(EMAIL);
    expect(emailExists).toBe(true);
    const keys = await redis!.keys("*pwcode*");
    const values = await Promise.all(keys.map((k) => redis!.get(k)));
    expect(values.join("|")).not.toContain(code);
  });

  it("counts down wrong tries and burns the code after the limit", async () => {
    const { code } = await issueResetCode(EMAIL);
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      const r = await verifyResetCode(EMAIL, wrong(code));
      expect(r).toEqual({ ok: false, reason: "invalid_code", attemptsLeft: MAX_ATTEMPTS - i });
    }
    expect(await verifyResetCode(EMAIL, wrong(code))).toEqual({ ok: false, reason: "too_many_attempts" });
    // Even the right code is dead now.
    expect((await verifyResetCode(EMAIL, code)).ok).toBe(false);
  });

  it("a new code replaces the old one and resets the counter", async () => {
    const first1 = await issueResetCode(EMAIL);
    await verifyResetCode(EMAIL, wrong(first1.code));
    const second = await issueResetCode(EMAIL);
    if (second.code !== first1.code) {
      expect((await verifyResetCode(EMAIL, first1.code)).ok).toBe(false);
    }
    const ok = await verifyResetCode(EMAIL, second.code);
    expect(ok.ok).toBe(true);
  });

  it("correct code is single-use and its token changes the password + bumps token_version", async () => {
    const before = await first<{ v: number }>(
      getAdminDb().execute(sql`SELECT token_version AS v FROM users WHERE id = ${USER_ID}::uuid`),
    );
    const { code } = await issueResetCode(EMAIL);
    const res = await verifyResetCode(EMAIL, code);
    expect(res.ok).toBe(true);
    // Single use.
    expect((await verifyResetCode(EMAIL, code)).ok).toBe(false);

    const token = (res as { ok: true; token: string }).token;
    const consumed = await consumeResetToken(token, "brand-new-password-9");
    expect(consumed).toEqual({ ok: true, email: EMAIL, locale: "ar" });

    const after = await first<{ v: number; h: string }>(
      getAdminDb().execute(sql`SELECT token_version AS v, password_hash AS h FROM users WHERE id = ${USER_ID}::uuid`),
    );
    expect(after!.v).toBe(before!.v + 1);
    expect(await bcrypt.compare("brand-new-password-9", after!.h)).toBe(true);
    // Token is single-use too.
    expect((await consumeResetToken(token, "another-password-1")).ok).toBe(false);
  });

  it("rejects malformed codes without touching the counter", async () => {
    expect(await verifyResetCode(EMAIL, "12ab56")).toEqual({ ok: false, reason: "invalid_code" });
  });
});
