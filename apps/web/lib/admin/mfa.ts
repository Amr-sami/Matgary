// SEC-22 — platform-admin TOTP enrolment.
//
// An admin without an authenticator signs in with the password and gets a
// session that can ONLY reach these two steps (requireAdmin's MFA wall):
//
//   start   → a fresh secret, held server-side (Redis, sealed, 10 min) under
//             the SESSION id — never trusted back from the client;
//   enable  → the admin proves a code from it; the secret is committed
//             (sealed at rest), the session is marked MFA-verified, and every
//             OTHER session of the admin is revoked.
//
// Re-enrolment over an existing authenticator is refused; a lost device is
// recovered by a super admin's password reset (lib/admin/admins.ts), which
// clears the enrolment.

import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { adminSessions, admins } from "@/lib/db/schema";
import { getAdminDb } from "./db";
import { redis } from "@/lib/redis";
import { globalKey } from "@/lib/cache";
import { buildOtpauthUri, generateTotpSecret } from "@/lib/totp";
import { verifyTotpOnce } from "@/lib/totp-replay";
import { openTotpSecret, sealTotpSecret } from "@/lib/totp-secret";
import { gateAdminTotpAttempt } from "./rate-limit";
import { markSessionMfaVerified } from "./session";

const PENDING_TTL_SEC = 10 * 60;

function pendingKey(sessionId: string): string {
  return globalKey("admin", "mfa", "pending", sessionId);
}

export class AdminMfaError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

export async function startAdminMfaEnrollment(args: {
  adminId: string;
  adminEmail: string;
  sessionId: string;
  alreadyEnrolled: boolean;
}): Promise<{ secret: string; otpauthUri: string }> {
  if (args.alreadyEnrolled) throw new AdminMfaError("ALREADY_ENROLLED", 409);
  if (!redis) throw new AdminMfaError("REDIS_UNAVAILABLE", 503);
  const secret = generateTotpSecret();
  await redis.set(pendingKey(args.sessionId), sealTotpSecret(secret), "EX", PENDING_TTL_SEC);
  return { secret, otpauthUri: buildOtpauthUri(`admin:${args.adminEmail}`, secret) };
}

export async function enableAdminMfa(args: {
  adminId: string;
  sessionId: string;
  code: string;
}): Promise<void> {
  if (!redis) throw new AdminMfaError("REDIS_UNAVAILABLE", 503);
  const gate = await gateAdminTotpAttempt(args.adminId);
  if (!gate.ok) throw new AdminMfaError("RATE_LIMITED", 429);
  const sealed = await redis.get(pendingKey(args.sessionId));
  if (!sealed) throw new AdminMfaError("NO_PENDING_ENROLLMENT", 409);
  const secret = openTotpSecret(sealed);
  if (!(await verifyTotpOnce(`admin:${args.adminId}`, args.code.replace(/\s+/g, ""), secret))) {
    throw new AdminMfaError("INVALID_TOTP", 400);
  }
  const db = getAdminDb();
  const updated = await db
    .update(admins)
    .set({ totpSecret: sealTotpSecret(secret), totpEnabledAt: sql`now()`, updatedAt: new Date() })
    .where(and(eq(admins.id, args.adminId), isNull(admins.totpEnabledAt)))
    .returning({ id: admins.id });
  if (updated.length === 0) throw new AdminMfaError("ALREADY_ENROLLED", 409);
  await redis.del(pendingKey(args.sessionId));
  await gate.release();
  await markSessionMfaVerified(args.sessionId);
  // Any other session of this admin was opened without a second factor.
  await db
    .delete(adminSessions)
    .where(and(eq(adminSessions.adminId, args.adminId), ne(adminSessions.id, args.sessionId)));
}
