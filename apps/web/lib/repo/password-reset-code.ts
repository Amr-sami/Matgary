import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";

import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { redis } from "@/lib/redis";
import { globalKey } from "@/lib/cache";
import { logger } from "@/lib/logger";
import { mintResetTokenForUser } from "@/lib/repo/password-reset";

/**
 * In-app password reset by emailed 6-digit code (the mobile app's flow:
 * email -> code -> new password -> sign in, without leaving the app).
 *
 * Security properties
 *   - code: 6 digits from crypto.randomInt, valid CODE_TTL_SEC (10 min)
 *   - stored only as SHA-256(userId:code) in Redis — a Redis dump is useless
 *   - one live code per email: issuing a new one replaces the old one
 *   - MAX_ATTEMPTS wrong tries (atomic INCR) burn the code
 *   - single use: a correct code is deleted before the reset token is minted
 *   - unknown email and wrong code look identical to the caller
 *   - success returns a short-lived reset token; the password change itself
 *     goes through consumeResetToken (bcrypt + token_version bump, which
 *     signs out every other session)
 * Per-IP / per-email send and verify throttles live in the API routes.
 */

export const CODE_TTL_SEC = 10 * 60;
export const MAX_ATTEMPTS = 5;
const CODE_LEN = 6;

function emailId(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}
const codeKey = (email: string) => globalKey("pwcode", emailId(email));
const triesKey = (email: string) => globalKey("pwcode-tries", emailId(email));
const hashCode = (userId: string, code: string) =>
  createHash("sha256").update(`${userId}:${code}`).digest("hex");

export interface IssuedCode {
  code: string;
  emailExists: boolean;
  locale: "ar" | "en";
}

/** Create (or replace) the reset code for an email. Same shape for unknown emails. */
export async function issueResetCode(email: string): Promise<IssuedCode> {
  const normalised = email.trim().toLowerCase();
  const code = String(randomInt(0, 10 ** CODE_LEN)).padStart(CODE_LEN, "0");
  const [user] = await db
    .select({ id: users.id, locale: users.locale })
    .from(users)
    .where(eq(users.email, normalised))
    .limit(1);
  const locale: "ar" | "en" = user?.locale === "en" ? "en" : "ar";
  if (!user || !redis) {
    if (!redis) logger.warn({ event: "pwcode.no_redis" });
    return { code, emailExists: false, locale };
  }
  try {
    await redis
      .multi()
      .set(codeKey(normalised), JSON.stringify({ userId: user.id, hash: hashCode(user.id, code) }), "EX", CODE_TTL_SEC)
      .del(triesKey(normalised))
      .exec();
  } catch (err) {
    logger.warn({ event: "pwcode.store_failed", reason: err instanceof Error ? err.message : String(err) });
    return { code, emailExists: false, locale };
  }
  return { code, emailExists: true, locale };
}

export type VerifyResult =
  | { ok: true; token: string }
  | { ok: false; reason: "invalid_code" | "too_many_attempts" | "internal"; attemptsLeft?: number };

/** Check a code. On success the code is burned and a reset token is returned. */
export async function verifyResetCode(email: string, code: string): Promise<VerifyResult> {
  const normalised = email.trim().toLowerCase();
  if (!redis) return { ok: false, reason: "internal" };
  if (!/^\d{6}$/.test(code)) return { ok: false, reason: "invalid_code" };

  let stored: string | null;
  try {
    stored = await redis.get(codeKey(normalised));
  } catch {
    return { ok: false, reason: "internal" };
  }
  if (!stored) return { ok: false, reason: "invalid_code" };

  let payload: { userId: string; hash: string };
  try {
    payload = JSON.parse(stored);
  } catch {
    return { ok: false, reason: "invalid_code" };
  }

  // Count the attempt before comparing, atomically, so parallel guesses
  // cannot slip past the limit.
  let tries: number;
  try {
    tries = await redis.incr(triesKey(normalised));
    if (tries === 1) await redis.expire(triesKey(normalised), CODE_TTL_SEC);
  } catch {
    return { ok: false, reason: "internal" };
  }
  if (tries > MAX_ATTEMPTS) {
    await redis.del(codeKey(normalised), triesKey(normalised)).catch(() => undefined);
    return { ok: false, reason: "too_many_attempts" };
  }

  const given = Buffer.from(hashCode(payload.userId, code), "hex");
  const expected = Buffer.from(payload.hash, "hex");
  const match = given.length === expected.length && timingSafeEqual(given, expected);
  if (!match) {
    if (tries >= MAX_ATTEMPTS) {
      await redis.del(codeKey(normalised), triesKey(normalised)).catch(() => undefined);
      return { ok: false, reason: "too_many_attempts" };
    }
    return { ok: false, reason: "invalid_code", attemptsLeft: MAX_ATTEMPTS - tries };
  }

  // Single use: burn the code before handing out the reset token.
  await redis.del(codeKey(normalised), triesKey(normalised)).catch(() => undefined);
  const token = await mintResetTokenForUser(payload.userId, normalised);
  if (!token) return { ok: false, reason: "internal" };
  return { ok: true, token };
}
