// SEC-22 / M-7 — platform-admin TOTP enrolment.
//
// An admin without an authenticator signs in with the password and gets a
// session that can ONLY reach these two steps (requireAdmin's MFA wall):
//
//   start   → the admin presents a one-time ENROLMENT CODE that a super_admin
//             (or the operator CLI) issued for them out of band
//             (lib/admin/mfa-enrollment-codes.ts). Only then is a fresh secret
//             staged server-side (Redis, sealed, 10 min) under the SESSION id,
//             together with the code's id — never trusted back from the client;
//   enable  → the admin proves a code from the secret; in ONE transaction the
//             enrolment code is consumed (single use) and the secret committed
//             (sealed at rest); the session is marked MFA-verified and every
//             OTHER session of the admin is revoked.
//
// The password alone therefore no longer enrols an authenticator (M-7: it
// was trust-on-first-use). Re-enrolment over an existing authenticator is
// refused; a lost device is recovered by a super admin's password reset
// (lib/admin/admins.ts), which clears the enrolment, plus a new code.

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
import {
  consumeEnrollmentCode,
  findLiveEnrollmentCode,
  gateEnrollmentCodeAttempt,
} from "./mfa-enrollment-codes";
import { logAuditEvent } from "./audit";
import { logger } from "@/lib/logger";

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

interface PendingEnrollment {
  /** Sealed base32 secret. */
  s: string;
  /** admin_mfa_enrollment_codes.id the admin presented at start. */
  c: string;
}

export async function startAdminMfaEnrollment(args: {
  adminId: string;
  adminEmail: string;
  sessionId: string;
  alreadyEnrolled: boolean;
  enrollmentCode: string;
  ip?: string | null;
  userAgent?: string | null;
}): Promise<{ secret: string; otpauthUri: string }> {
  if (args.alreadyEnrolled) throw new AdminMfaError("ALREADY_ENROLLED", 409);
  if (!redis) throw new AdminMfaError("REDIS_UNAVAILABLE", 503);
  // M-7 — the out-of-band proof. Budgeted per admin (fails closed).
  const gate = await gateEnrollmentCodeAttempt(args.adminId);
  if (!gate.ok) throw new AdminMfaError("RATE_LIMITED", 429);
  const codeId = await findLiveEnrollmentCode(args.adminId, args.enrollmentCode);
  if (!codeId) {
    await logAuditEvent({
      adminId: args.adminId,
      action: "auth.mfa_enrollment_code_rejected",
      ip: args.ip ?? null,
      userAgent: args.userAgent ?? null,
    });
    throw new AdminMfaError("INVALID_ENROLLMENT_CODE", 400);
  }
  await gate.release();
  const secret = generateTotpSecret();
  const pending: PendingEnrollment = { s: sealTotpSecret(secret), c: codeId };
  await redis.set(pendingKey(args.sessionId), JSON.stringify(pending), "EX", PENDING_TTL_SEC);
  return { secret, otpauthUri: buildOtpauthUri(`admin:${args.adminEmail}`, secret) };
}

function parsePending(raw: string | null): PendingEnrollment | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Partial<PendingEnrollment>;
    // A pre-M-7 entry (a bare sealed secret) has no code: start over.
    return typeof p?.s === "string" && typeof p?.c === "string" ? { s: p.s, c: p.c } : null;
  } catch {
    return null;
  }
}

export async function enableAdminMfa(args: {
  adminId: string;
  sessionId: string;
  code: string;
}): Promise<void> {
  if (!redis) throw new AdminMfaError("REDIS_UNAVAILABLE", 503);
  const gate = await gateAdminTotpAttempt(args.adminId);
  if (!gate.ok) throw new AdminMfaError("RATE_LIMITED", 429);
  const pending = parsePending(await redis.get(pendingKey(args.sessionId)));
  if (!pending) throw new AdminMfaError("NO_PENDING_ENROLLMENT", 409);
  const secret = openTotpSecret(pending.s);
  if (!(await verifyTotpOnce(`admin:${args.adminId}`, args.code.replace(/\s+/g, ""), secret))) {
    throw new AdminMfaError("INVALID_TOTP", 400);
  }
  const db = getAdminDb();
  await db.transaction(async (tx) => {
    // Single use: consumed together with the enrolment, or not at all.
    if (!(await consumeEnrollmentCode(tx, args.adminId, pending.c))) {
      throw new AdminMfaError("ENROLLMENT_CODE_EXPIRED", 409);
    }
    const updated = await tx
      .update(admins)
      .set({ totpSecret: sealTotpSecret(secret), totpEnabledAt: sql`now()`, updatedAt: new Date() })
      .where(and(eq(admins.id, args.adminId), isNull(admins.totpEnabledAt)))
      .returning({ id: admins.id });
    if (updated.length === 0) throw new AdminMfaError("ALREADY_ENROLLED", 409);
  });
  await redis.del(pendingKey(args.sessionId));
  await gate.release();
  await markSessionMfaVerified(args.sessionId);
  // Any other session of this admin was opened without a second factor.
  await db
    .delete(adminSessions)
    .where(and(eq(adminSessions.adminId, args.adminId), ne(adminSessions.id, args.sessionId)));
  // Ops alerting hook (M-7): every enrolment is also an audit row
  // (auth.mfa_enrolled, written by the route).
  logger.warn({ event: "admin.mfa_enrolled", adminId: args.adminId, enrollmentCodeId: pending.c });
}
