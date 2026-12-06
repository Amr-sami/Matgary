// Admin session helpers — token generation, cookie I/O, server-side session
// lookup. Separate from tenant NextAuth so a cookie collision is impossible.

import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { adminSessions, admins } from "@/lib/db/schema";
import { getAdminDb } from "./db";
import { ADMIN_SESSION_COOKIE } from "./cookie";
import { clientIpOrNull } from "@/lib/request-ip";
// Re-exported so existing route imports stay valid. Edge code that needs only
// the constant should import from `./cookie` directly.
export { ADMIN_SESSION_COOKIE };

/** Session lengths from spec §2.1. */
export const SESSION_IDLE_TTL_MS = 2 * 60 * 60 * 1000;     // 2 h
export const SESSION_ABS_TTL_MS = 8 * 60 * 60 * 1000;      // 8 h

export interface ResolvedAdminSession {
  sessionId: string;
  adminId: string;
  adminEmail: string;
  adminRole: "super_admin" | "ops_admin" | "it_admin";
  mustRotate: boolean;
  displayName: string | null;
  expiresAt: Date;
  /** SEC-22 — a TOTP code was verified for this session. When false, only
   *  the MFA enrolment endpoints answer (requireAdmin). */
  mfaVerified: boolean;
  /** Whether the admin has an authenticator enrolled at all. */
  mfaEnrolled: boolean;
}

/** 32 raw bytes → base64url. This goes in the cookie; the `session_token`
 *  column carries only its SHA-256 (SEC-22, migration 0080). */
export function generateSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

/** SHA-256 hex of a raw session token — what admin_sessions stores. */
export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Create a new admin_sessions row and return the token to put in a cookie. */
export async function createSession(args: {
  adminId: string;
  ip: string | null;
  userAgent: string | null;
  /** True when the login verified a TOTP code. */
  mfaVerified?: boolean;
}): Promise<{ token: string; expiresAt: Date }> {
  const db = getAdminDb();
  const token = generateSessionToken();
  const expiresAt = new Date(Date.now() + SESSION_ABS_TTL_MS);
  await db.insert(adminSessions).values({
    adminId: args.adminId,
    sessionToken: hashSessionToken(token),
    ip: args.ip,
    userAgent: args.userAgent,
    expiresAt,
    mfaVerifiedAt: args.mfaVerified ? new Date() : null,
  });
  return { token, expiresAt };
}

/** Resolve the current request's session from the cookie. Returns null when
 *  there's no cookie, no matching row, or the row has expired. Bumps
 *  last_seen_at on every hit (cheap; the index covers the predicate). */
export async function resolveSessionFromCookies(): Promise<ResolvedAdminSession | null> {
  const c = await cookies();
  const token = c.get(ADMIN_SESSION_COOKIE)?.value;
  if (!token) return null;
  return resolveSession(token);
}

/** Variant that takes a raw token — handy in the proxy where the cookie
 *  store isn't available the same way. */
export async function resolveSession(
  token: string,
): Promise<ResolvedAdminSession | null> {
  const db = getAdminDb();
  const now = new Date();
  const rows = await db
    .select({
      sessionId: adminSessions.id,
      adminId: adminSessions.adminId,
      adminEmail: admins.email,
      adminRole: admins.role,
      mustRotate: admins.mustRotate,
      displayName: admins.displayName,
      disabledAt: admins.disabledAt,
      expiresAt: adminSessions.expiresAt,
      lastSeenAt: adminSessions.lastSeenAt,
      mfaVerifiedAt: adminSessions.mfaVerifiedAt,
      totpEnabledAt: admins.totpEnabledAt,
    })
    .from(adminSessions)
    .innerJoin(admins, eq(admins.id, adminSessions.adminId))
    .where(
      and(
        eq(adminSessions.sessionToken, hashSessionToken(token)),
        gt(adminSessions.expiresAt, now),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  if (row.disabledAt) return null;
  // Idle TTL — sliding 2h window. Beyond it, the session is dead even if
  // the absolute expires_at is in the future.
  const idleCutoff = new Date(Date.now() - SESSION_IDLE_TTL_MS);
  if (row.lastSeenAt < idleCutoff) return null;
  // Touch last_seen_at. Fire and forget — failure here doesn't invalidate
  // the session.
  db
    .update(adminSessions)
    .set({ lastSeenAt: now })
    .where(eq(adminSessions.id, row.sessionId))
    .catch(() => {});
  return {
    sessionId: row.sessionId,
    adminId: row.adminId,
    adminEmail: row.adminEmail,
    adminRole: row.adminRole as "super_admin" | "ops_admin" | "it_admin",
    mustRotate: row.mustRotate,
    displayName: row.displayName,
    expiresAt: row.expiresAt,
    // Verified only if the session proved a code AND the admin still has an
    // authenticator (a reset by a super admin clears it).
    mfaVerified: !!row.mfaVerifiedAt && !!row.totpEnabledAt,
    mfaEnrolled: !!row.totpEnabledAt,
  };
}

/** SEC-22 — mark this session as having proved a TOTP code (right after the
 *  admin enrolled one in it). */
export async function markSessionMfaVerified(sessionId: string): Promise<void> {
  const db = getAdminDb();
  await db
    .update(adminSessions)
    .set({ mfaVerifiedAt: sql`now()` })
    .where(eq(adminSessions.id, sessionId));
}

/** Revoke a single session (current sign-out). */
export async function revokeSession(sessionId: string): Promise<void> {
  const db = getAdminDb();
  await db.delete(adminSessions).where(eq(adminSessions.id, sessionId));
}

/** Revoke every session belonging to an admin (sign-out-everywhere, also
 *  used by Specs 05 + 07 to evict a target admin after role / password
 *  changes). */
export async function revokeAllSessionsForAdmin(adminId: string): Promise<void> {
  const db = getAdminDb();
  await db.delete(adminSessions).where(eq(adminSessions.adminId, adminId));
}

/** Best-effort IP extraction — the shared lib/request-ip trust order. */
export async function readRequestIp(): Promise<string | null> {
  return clientIpOrNull(await headers());
}

export async function readUserAgent(): Promise<string | null> {
  const h = await headers();
  return h.get("user-agent");
}
