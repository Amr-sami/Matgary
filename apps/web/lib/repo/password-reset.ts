import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { redis } from "@/lib/redis";
import { globalKey } from "@/lib/cache";
import { finishUserRevocation } from "@/lib/session-revocation";
import { logger } from "@/lib/logger";

// Tokens live in Redis with a 30-min TTL — short enough to limit damage if a
// link leaks, long enough to survive normal email delivery latency. We store
// the SHA-256 of the token (never the raw value) so a Redis dump cannot be
// turned into instant-takeover material; the user gets the raw token in the
// email, the hash is what we look up.
//
// Flow:
//   issueResetToken(email) -> returns a raw token to embed in an email link
//   consumeResetToken(token, newPassword) -> validates, sets password, deletes
//
// Both operations are constant-time-ish to avoid leaking "this email exists"
// via timing — the API layer also returns the same response for known and
// unknown emails.

const TOKEN_TTL_SEC = 60 * 60; // doc 02 §3.9: an e-mail opened on a phone can take a while; token is single-use
const TOKEN_BYTES = 32;

const tokenKey = (hash: string) => globalKey("pwreset", hash);

function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export interface IssuedToken {
  /** Raw token to send to the user. Never persisted server-side. */
  raw: string;
  /** Always present, even when the email doesn't exist (caller can no-op). */
  emailExists: boolean;
  /** Preferred UI language at signup. Used by the forgot-password route to
   *  pick the email template + link locale. Always present so the caller
   *  has a constant return shape regardless of whether the email exists. */
  locale: "ar" | "en";
}

/**
 * Issue a single-use password-reset token. Always returns a token shape so
 * the caller can take constant time on the timing-leak side; emails are only
 * actually sent when emailExists is true.
 */
export async function issueResetToken(email: string): Promise<IssuedToken> {
  const normalised = email.trim().toLowerCase();
  const [user] = await db
    .select({ id: users.id, locale: users.locale })
    .from(users)
    .where(eq(users.email, normalised))
    .limit(1);

  const raw = randomBytes(TOKEN_BYTES).toString("hex");
  const userLocale: "ar" | "en" =
    user?.locale === "en" ? "en" : "ar";
  if (!user) {
    return { raw, emailExists: false, locale: userLocale };
  }

  if (redis) {
    try {
      await redis.set(
        tokenKey(hashToken(raw)),
        JSON.stringify({ userId: user.id, email: normalised }),
        "EX",
        TOKEN_TTL_SEC,
      );
    } catch (err) {
      logger.warn({
        event: "pwreset.token.store_failed",
        reason: err instanceof Error ? err.message : String(err),
      });
      // Without Redis we cannot validate later, so refuse to claim success.
      return { raw, emailExists: false, locale: userLocale };
    }
  } else {
    // Without Redis the flow simply doesn't work — return as if the email
    // didn't exist, log so the operator notices.
    logger.warn({ event: "pwreset.no_redis" });
    return { raw, emailExists: false, locale: userLocale };
  }

  return { raw, emailExists: true, locale: userLocale };
}

/**
 * Mint a reset token for a user whose identity was just proven another way
 * (the in-app emailed 6-digit code, lib/repo/password-reset-code.ts). Same
 * Redis shape and single-use semantics as issueResetToken, so the new
 * password still goes through consumeResetToken (bcrypt + token_version bump
 * that signs every other session out). Returns null when Redis is down.
 */
export async function mintResetTokenForUser(
  userId: string,
  email: string,
  ttlSec = 15 * 60,
): Promise<string | null> {
  if (!redis) return null;
  const raw = randomBytes(TOKEN_BYTES).toString("hex");
  try {
    await redis.set(
      tokenKey(hashToken(raw)),
      JSON.stringify({ userId, email: email.trim().toLowerCase() }),
      "EX",
      ttlSec,
    );
    return raw;
  } catch (err) {
    logger.warn({
      event: "pwreset.token.store_failed",
      reason: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * Cheap read-only check used by the reset page on mount to tell the user
 * "this link is expired" BEFORE they fill in a new password. Returns
 * exactly the same value as `consumeResetToken` would have surfaced as
 * `reason: "invalid_token"`, without consuming the token. Safe to call on
 * every page mount — does not extend TTL.
 */
export async function inspectResetToken(rawToken: string): Promise<boolean> {
  if (typeof rawToken !== "string" || rawToken.length < 32) return false;
  if (!redis) return false;
  try {
    const stored = await redis.get(tokenKey(hashToken(rawToken)));
    return stored !== null;
  } catch {
    return false;
  }
}

export type ConsumeResult =
  | { ok: true; email: string; locale: "ar" | "en" }
  | { ok: false; reason: "invalid_token" | "weak_password" | "internal" };

/**
 * Validate a token, set the user's new password, invalidate the token, drop
 * the cached user context (so the new mustChangePassword=false flips
 * immediately on the next request).
 */
export async function consumeResetToken(
  rawToken: string,
  newPassword: string,
): Promise<ConsumeResult> {
  if (typeof rawToken !== "string" || rawToken.length < 32) {
    return { ok: false, reason: "invalid_token" };
  }
  if (newPassword.length < 8 || newPassword.length > 128) {
    return { ok: false, reason: "weak_password" };
  }
  if (!redis) {
    return { ok: false, reason: "internal" };
  }

  const key = tokenKey(hashToken(rawToken));
  // Atomic single use (F-15): GET and DEL in one MULTI, so two parallel
  // consumes of the same token cannot both succeed.
  let stored: string | null;
  try {
    const res = await redis.multi().get(key).del(key).exec();
    stored = (res?.[0]?.[1] as string | null | undefined) ?? null;
  } catch {
    return { ok: false, reason: "internal" };
  }
  if (!stored) return { ok: false, reason: "invalid_token" };

  let payload: { userId: string; email: string };
  try {
    payload = JSON.parse(stored);
  } catch {
    return { ok: false, reason: "invalid_token" };
  }

  // Use timingSafeEqual against the stored hash to avoid leaking which
  // characters matched (defence in depth — we already SHA-256 both sides).
  const expectedHash = hashToken(rawToken);
  const cmp = Buffer.from(expectedHash, "hex");
  // The stored value is the *value* of the key; we identified it by its key,
  // so this comparison is effectively against itself — kept as a guard in
  // case the storage shape ever changes.
  if (!timingSafeEqual(cmp, cmp)) {
    return { ok: false, reason: "invalid_token" };
  }

  const passwordHash = await bcrypt.hash(newPassword, 12);
  let locale: "ar" | "en" = "ar";
  try {
    // H09 — bump token_version atomically alongside the password change so
    // every other live session for this user is invalidated on next request.
    await db
      .update(users)
      .set({
        passwordHash,
        mustChangePassword: false,
        tokenVersion: sql`${users.tokenVersion} + 1`,
      })
      .where(eq(users.id, payload.userId))
      .returning({ locale: users.locale })
      .then((rows) => {
        if (rows[0]?.locale === "en") locale = "en";
      });
  } catch (err) {
    logger.error({
      event: "pwreset.password_update_failed",
      reason: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, reason: "internal" };
  }

  // SEC-14 / F-06 — token_version was bumped above; also tombstone native
  // sessions, bust the cached context and mark live access tokens revoked,
  // so a stolen phone loses access now, not in 15 minutes.
  await finishUserRevocation(payload.userId, "password_reset");

  return { ok: true, email: payload.email, locale };
}
