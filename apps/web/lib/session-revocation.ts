import { sql } from "drizzle-orm";

import { db, withUserScope } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { cacheDel, cacheSet, globalKey } from "@/lib/cache";
import { logger } from "@/lib/logger";

// SEC-02 / SEC-14 — the ONE server-side revocation mechanism, for both
// transports. Kept free of next-auth / next/headers so repositories
// (lib/repo/team.ts, password-reset, admin actions) can call it directly and
// stay importable from scripts and tests.
//
// How a session dies, and how fast:
//
//   users.token_version   bumped → every web cookie session (lib/auth.ts
//                         refreshJwtClaims compares the JWT `tv`) and every
//                         native access token (lib/api/auth-helpers.ts
//                         compares the access-token `tv`) is refused on its
//                         next request; every native refresh token is refused
//                         at /api/v1/auth/refresh (auth_devices.token_version
//                         baseline). The live value is read through the
//                         user-context cache, which this module busts, so the
//                         effective window is ~0 (≤ USER_CONTEXT_TTL_SEC = 60 s
//                         worst case, see refreshJwtClaims).
//   auth_devices          live rows are tombstoned with the reason, so the
//                         "signed-in devices" list is truthful immediately.
//   revoked:uid:<id>      Redis marker for the access-token lifetime — a
//                         second, independent stop for native access tokens.
//
// Membership removal needs no bump (the user row goes; the context then has
// no tenant and both transports answer 401), but still busts and marks.

/** Exact user-context cache key — must match lib/auth.ts. */
export function userContextKey(userId: string): string {
  return globalKey("userctx", userId);
}

/** `userctx:bust:<id>` — when the context was last busted (ms). */
export function userContextBustKey(userId: string): string {
  return globalKey("userctx", "bust", userId);
}

/** How long a bust stamp is kept: longer than any in-flight context load. */
export const USER_CONTEXT_BUST_STAMP_TTL_SEC = 120;

/** Drop the cached membership/perm bundle for a user.
 *
 *  SEC-14 (refill race) — a request that read the DB just BEFORE a
 *  revocation could write its stale bundle back into the cache just AFTER
 *  the delete, keeping a revoked cookie valid for the 60 s TTL. The bust now
 *  also leaves a stamp; a loader that started before the stamp does not
 *  cache its result (lib/auth.ts loadTenantContext). */
export async function bustUserContextCache(userId: string): Promise<void> {
  await cacheSet(userContextBustKey(userId), Date.now(), USER_CONTEXT_BUST_STAMP_TTL_SEC);
  await cacheDel(userContextKey(userId));
}

/** Lifetime of a native access token (mirrors lib/api/native-token.ts). */
const ACCESS_TTL_SEC = 15 * 60;

/** `revoked:did:<deviceId>` — the auth_devices row an access token names. */
export function revokedDeviceKey(deviceId: string): string {
  return globalKey("revoked", "did", deviceId);
}

/** `revoked:uid:<userId>` — every device of the user. */
export function revokedUserKey(userId: string): string {
  return globalKey("revoked", "uid", userId);
}

interface RevokedMark {
  at: number;
}

/** Mark auth_devices rows as revoked for the access-token lifetime. Empty
 *  ids are skipped. Never throws. */
export async function markDevicesRevoked(deviceIds: readonly string[]): Promise<void> {
  const ids = deviceIds.filter((id) => typeof id === "string" && id.length > 0);
  if (ids.length === 0) return;
  const mark: RevokedMark = { at: Date.now() };
  try {
    await Promise.all(ids.map((id) => cacheSet(revokedDeviceKey(id), mark, ACCESS_TTL_SEC)));
  } catch (err) {
    logger.warn({ event: "auth.revocation_mark_failed", scope: "device", err: String(err) });
  }
}

/** Mark every access token of a user minted up to NOW as revoked, for the
 *  access-token lifetime. Never throws. */
export async function markUserRevoked(userId: string): Promise<void> {
  if (!userId) return;
  const mark: RevokedMark = { at: Date.now() };
  try {
    await cacheSet(revokedUserKey(userId), mark, ACCESS_TTL_SEC);
  } catch (err) {
    logger.warn({ event: "auth.revocation_mark_failed", scope: "user", err: String(err) });
  }
}

/** Why a user's sessions were revoked — written to auth_devices.revoked_reason. */
export type RevocationReason =
  | "token_version_bump"
  | "password_change"
  | "password_reset"
  | "owner_password_reset"
  | "admin_password_reset"
  | "permissions_reduced"
  | "member_removed"
  | "sign_out_everywhere"
  | "two_factor_change";

/**
 * Tombstone the user's live native sessions, bust the cached context and set
 * the access-token marker. Call AFTER a token_version bump that happened in
 * the caller's own UPDATE (password reset, admin reset, 2FA toggle), or after
 * deleting the membership. Never throws on the cache half.
 */
export async function finishUserRevocation(
  userId: string,
  reason: RevocationReason,
): Promise<void> {
  await withUserScope(userId, (tx) => tx.execute(sql`
    UPDATE auth_devices
       SET revoked_at = now(), revoked_reason = ${reason}
     WHERE user_id = ${userId}
       AND revoked_at IS NULL
  `));
  await bustUserContextCache(userId);
  await markUserRevoked(userId);
  logger.info({ event: "auth.sessions_revoked", userId, reason });
}

/**
 * Revoke EVERY session of a user on both transports: bump
 * users.token_version, then `finishUserRevocation`.
 */
export async function revokeUserSessions(
  userId: string,
  reason: RevocationReason,
): Promise<void> {
  await db
    .update(users)
    .set({ tokenVersion: sql`${users.tokenVersion} + 1` })
    .where(sql`${users.id} = ${userId}`);
  await finishUserRevocation(userId, reason);
}
