import { isRevoked } from "@/lib/api/auth-helpers";
import { resolveTenantContext } from "@/lib/auth";

// L-A4 — liveness of long-lived authenticated responses (the notification
// SSE stream). requireTenant decides once, at open; these re-decide on each
// heartbeat from the cached user context (≤ 60 s, busted by every revocation
// path) plus the Redis revocation markers, so a revoked / suspended session
// loses its stream within one heartbeat, not after the 5-minute lifeguard.

/** Baseline captured when the stream opened, compared on each heartbeat. */
export interface StreamSessionBaseline {
  userId: string;
  tenantId: string;
  tokenVersion: number;
  /** Bearer only: the auth_devices row of the access token. */
  deviceId: string | null;
  /** Seconds — revocation marks set after this kill the stream. */
  openedAtSec: number;
}

/** False once the session that opened the stream would no longer be
 *  accepted: token_version bumped (password change/reset, sign-out
 *  everywhere, demotion, 2FA change), membership removed or moved, tenant
 *  suspended, or (bearer) the device / user revocation marker set. Fails
 *  closed: an error reading the state ends the stream (the client
 *  reconnects through the full check). */
export async function streamSessionStillValid(b: StreamSessionBaseline): Promise<boolean> {
  try {
    const live = await resolveTenantContext(b.userId);
    if (!live.tenantId || live.tenantId !== b.tenantId) return false;
    if (live.tokenVersion !== b.tokenVersion) return false;
    if (live.tenantSuspendedAt) return false;
    if (b.deviceId && (await isRevoked(b.userId, b.deviceId, b.openedAtSec))) return false;
    return true;
  } catch {
    return false;
  }
}

