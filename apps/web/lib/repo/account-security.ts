import { and, eq, isNull, sql } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { db } from "@/lib/db";
import { users } from "@/lib/db/schema";
import {
  buildOtpauthUri,
  findRecoveryCodeIndex,
  generateRecoveryCodes,
  generateTotpSecret,
} from "@/lib/totp";
import { verifyTotpOnce } from "@/lib/totp-replay";
import { rateLimitReserve } from "@/lib/ratelimit";
import { finishUserRevocation, revokeUserSessions } from "@/lib/session-revocation";
import { isLegacyTotpSecret, openTotpSecret, sealTotpSecret } from "@/lib/totp-secret";

// F-03 — 2FA mutation paths (disable + regenerate) require a TOTP code on
// top of the user's password. Without throttling, a stolen session + known
// password could brute-force the 6-digit code (~1M combinations) at full
// CPU speed. The login flow's `auth.totp` bucket doesn't apply here, so
// we mirror the same pattern at this layer: 5 wrong attempts in 15 min
// locks the user out of these mutations. Successful calls don't consume
// the bucket so a legit user with typo'd codes doesn't lock themselves
// out fast. Bucket is per-user (not per-IP) so an attacker on a fresh
// IP can't reset the counter by switching networks.
const TOTP_MUT_LIMIT = 5;
const TOTP_MUT_WINDOW_SEC = 15 * 60;

export class TotpRateLimitedError extends Error {
  constructor() {
    super("RATE_LIMITED");
    this.name = "TotpRateLimitedError";
  }
}

/** SEC-15 — reserve one attempt BEFORE the bcrypt / TOTP work (atomic, so
 *  a parallel burst cannot exceed the limit); the caller releases it when
 *  the attempt succeeds. Fails closed on a Redis error (SEC-23). */
async function reserveTotpMutationAttempt(
  userId: string,
): Promise<{ ok: boolean; release: () => Promise<void> }> {
  const r = await rateLimitReserve("auth.totp.account_mut", userId, {
    limit: TOTP_MUT_LIMIT,
    windowSec: TOTP_MUT_WINDOW_SEC,
    failClosed: true,
  });
  return { ok: r.ok, release: r.release };
}

// H03 — server-side helpers for the 2FA lifecycle. All mutations bust the
// user-context cache so a newly-enrolled / disabled state is reflected on
// the next request without waiting for the 60 s TTL.

export interface EnrollmentPreview {
  /** Base32 secret — committed to the user row only after verifyAndEnable. */
  secret: string;
  /** otpauth:// URI for QR rendering. */
  otpauthUri: string;
}

export async function startEnrollment(email: string): Promise<EnrollmentPreview> {
  const secret = generateTotpSecret();
  return { secret, otpauthUri: buildOtpauthUri(email, secret) };
}

export interface EnableResult {
  recoveryCodes: string[];
}

/** Commit a verified TOTP secret to the user, generate + store hashed
 *  recovery codes, and return the plaintext codes once for display.
 *
 *  SEC-21 — re-authentication: the caller must prove the CURRENT password
 *  (a stolen session or an impersonating admin cannot enrol their own
 *  authenticator and lock the owner out), and an account that already has
 *  2FA cannot be re-enrolled over the top — disable first (password + code).
 *  Throws BAD_PASSWORD / ALREADY_ENABLED / INVALID_TOTP / RATE_LIMITED. */
export async function verifyAndEnable(
  userId: string,
  secret: string,
  token: string,
  password: string,
): Promise<EnableResult> {
  const attempt = await reserveTotpMutationAttempt(userId);
  if (!attempt.ok) throw new TotpRateLimitedError();
  const [u] = await db
    .select({ passwordHash: users.passwordHash, totpEnabledAt: users.totpEnabledAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!u?.passwordHash) throw new Error("BAD_PASSWORD");
  if (u.totpEnabledAt) throw new Error("ALREADY_ENABLED");
  if (!(await bcrypt.compare(password, u.passwordHash))) throw new Error("BAD_PASSWORD");
  if (!(await verifyTotpOnce(`user:${userId}`, token, secret))) {
    throw new Error("INVALID_TOTP");
  }
  const codes = await generateRecoveryCodes();
  const updated = await db
    .update(users)
    .set({
      totpSecret: sealTotpSecret(secret),
      totpEnabledAt: new Date(),
      recoveryCodesHash: codes.map((c) => c.hash),
      tokenVersion: sql`${users.tokenVersion} + 1`,
    })
    // Never overwrite an enrolment that landed concurrently.
    .where(and(eq(users.id, userId), isNull(users.totpEnabledAt)))
    .returning({ id: users.id });
  if (updated.length === 0) throw new Error("ALREADY_ENABLED");
  await attempt.release();
  await finishUserRevocation(userId, "two_factor_change");
  return { recoveryCodes: codes.map((c) => c.plaintext) };
}

export async function disable2fa(
  userId: string,
  password: string,
  token: string,
): Promise<void> {
  // F-03 / SEC-15 — reserve before the bcrypt + verifyTotp work.
  const attempt = await reserveTotpMutationAttempt(userId);
  if (!attempt.ok) throw new TotpRateLimitedError();
  const [u] = await db
    .select({
      passwordHash: users.passwordHash,
      totpSecret: users.totpSecret,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!u?.passwordHash || !u.totpSecret) throw new Error("NOT_ENROLLED");
  if (!(await bcrypt.compare(password, u.passwordHash))) {
    throw new Error("BAD_PASSWORD");
  }
  if (!(await verifyTotpOnce(`user:${userId}`, token, openTotpSecret(u.totpSecret)))) {
    throw new Error("INVALID_TOTP");
  }
  await attempt.release();
  await db
    .update(users)
    .set({
      totpSecret: null,
      totpEnabledAt: null,
      recoveryCodesHash: null,
      tokenVersion: sql`${users.tokenVersion} + 1`,
    })
    .where(eq(users.id, userId));
  await finishUserRevocation(userId, "two_factor_change");
}

export async function regenerateRecoveryCodes(
  userId: string,
  password: string,
  token: string,
): Promise<string[]> {
  // F-03 / SEC-15 — same rate-limit shape as disable2fa.
  const attempt = await reserveTotpMutationAttempt(userId);
  if (!attempt.ok) throw new TotpRateLimitedError();
  const [u] = await db
    .select({
      passwordHash: users.passwordHash,
      totpSecret: users.totpSecret,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!u?.passwordHash || !u.totpSecret) throw new Error("NOT_ENROLLED");
  if (!(await bcrypt.compare(password, u.passwordHash))) {
    throw new Error("BAD_PASSWORD");
  }
  if (!(await verifyTotpOnce(`user:${userId}`, token, openTotpSecret(u.totpSecret)))) {
    throw new Error("INVALID_TOTP");
  }
  await attempt.release();
  const codes = await generateRecoveryCodes();
  await db
    .update(users)
    .set({ recoveryCodesHash: codes.map((c) => c.hash) })
    .where(eq(users.id, userId));
  return codes.map((c) => c.plaintext);
}

/** Used by the credentials authorize step: given a logged-in-in-progress
 *  user, verify the supplied 6-digit TOTP or one of the recovery codes.
 *  On recovery-code success the consumed hash is removed from the array. */
export async function verifySecondFactor(
  userId: string,
  candidate: string,
): Promise<boolean> {
  const [u] = await db
    .select({
      totpSecret: users.totpSecret,
      totpEnabledAt: users.totpEnabledAt,
      recoveryCodesHash: users.recoveryCodesHash,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!u?.totpSecret || !u.totpEnabledAt) return true; // 2FA off — pass-through.
  const stripped = candidate.replace(/\s+/g, "");
  if (await verifyTotpOnce(`user:${userId}`, stripped, openTotpSecret(u.totpSecret))) {
    if (isLegacyTotpSecret(u.totpSecret)) {
      await db
        .update(users)
        .set({ totpSecret: sealTotpSecret(u.totpSecret) })
        .where(eq(users.id, userId));
    }
    return true;
  }
  const hashes = (u.recoveryCodesHash ?? []) as string[];
  const idx = await findRecoveryCodeIndex(candidate, hashes);
  if (idx >= 0) {
    const next = hashes.filter((_, i) => i !== idx);
    await db
      .update(users)
      .set({ recoveryCodesHash: next })
      .where(eq(users.id, userId));
    return true;
  }
  return false;
}

/** H09 — atomic increment of `users.token_version`. Invalidates every JWT
 *  issued for this user before the call. Callers should also bust the
 *  user-context cache so the bump is visible on the next request.
 *
 *  Native sessions (auth_devices) are swept in the same call. Their refresh
 *  route would refuse them anyway — each row records the token_version it
 *  was issued under (migration 0052) and is compared on every rotation —
 *  but tombstoning here makes the "your devices" list truthful immediately
 *  instead of after each device's next refresh, and leaves a reason on the
 *  row. Access tokens already in hand stay valid for their remaining life
 *  (≤ 15 minutes): they are verified statelessly, by design. */
export async function bumpTokenVersion(userId: string): Promise<void> {
  // SEC-14 — one mechanism for both transports (lib/session-revocation.ts):
  // bump, tombstone native sessions, bust the cached context and mark live
  // access tokens revoked.
  await revokeUserSessions(userId, "token_version_bump");
}

export async function isTotpEnabled(userId: string): Promise<boolean> {
  const [u] = await db
    .select({ totpEnabledAt: users.totpEnabledAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return !!u?.totpEnabledAt;
}
