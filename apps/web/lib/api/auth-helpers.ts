import { auth, resolveTenantContext } from "@/lib/auth";
import { NextResponse } from "next/server";
import { headers } from "next/headers";
import type { Permission } from "@/lib/permissions";
import { can } from "@/lib/permissions";
import { logger } from "@/lib/logger";
import {
  bearerFromHeader,
  verifyAccessToken,
} from "@/lib/api/native-token";
import { cacheGet } from "@/lib/cache";
import {
  markDevicesRevoked,
  markUserRevoked,
  revokedDeviceKey,
  revokedUserKey,
} from "@/lib/session-revocation";
import {
  enterRequestContext,
  getRequestContext,
  setRequestContext,
} from "@/lib/request-context";
import {
  resolveActiveBranchResult,
  type BranchContext,
} from "./branch-context";
import {
  type HeartbeatTransport,
  touchHeartbeat,
} from "@/lib/admin/presence";

/**
 * Ensure the in-flight request has an AsyncLocalStorage context. The
 * middleware stamps `x-request-id` on the request headers; if no context
 * is already active for this async-boundary, we open one with `enterWith`
 * so every downstream await in the same handler sees the same request id.
 *
 * Idempotent — `requireTenant` (called by every route) invokes this, and
 * `requireTenantWithBranch` / `requirePermission` re-call without re-entry.
 */
async function ensureRequestContext(
  patch?: Partial<{ tenantId: string; userId: string }>,
): Promise<void> {
  const existing = getRequestContext();
  if (existing) {
    if (patch) setRequestContext(patch);
    return;
  }
  let reqId: string | null = null;
  try {
    const h = await headers();
    reqId = h.get("x-request-id");
  } catch {
    reqId = null;
  }
  enterRequestContext({
    requestId: reqId || crypto.randomUUID(),
    ...(patch ?? {}),
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Instant revocation (doc 14 §10 H4)
//
// Access tokens are verified statelessly, so a device the user revoked kept
// working for the remaining life of its token (≤ ACCESS_TTL_SEC). This is the
// small stateful supplement: every revocation path (sign out this device,
// sign out everywhere, password change, 2FA toggle) drops a marker in Redis
// keyed by the device row id (`did` claim) or the user id, with the access
// TTL as its lifetime — by the time it expires, no token minted before the
// revocation can still be valid. The bearer path consults both markers after
// the signature check and answers 401 REVOKED.
//
// Fail-open, on purpose: lib/cache already swallows every Redis error into a
// miss/no-op, so an outage degrades to the pre-H4 behaviour (revocation lands
// at the next refresh) rather than locking every native client out.
// ─────────────────────────────────────────────────────────────────────────────

// Marker keys and writers live in lib/session-revocation.ts (shared with the
// repositories that revoke); re-exported for existing imports.
export { markDevicesRevoked, markUserRevoked, revokedDeviceKey, revokedUserKey };

/** Marker value: when (ms since epoch) the revocation happened. */
interface RevokedMark {
  at: number;
}

/** Pure verdict for the user-level marker: a token is revoked when it was
 *  issued in a second EARLIER than the mark. `iat` is unix SECONDS (JWT), the
 *  mark is ms, so both are compared at second precision: a token minted in the
 *  same second as the revocation passes — the only session that can be is the
 *  one the user is minting right now (sign-out-everywhere followed by an
 *  immediate sign-in, or 2FA enable in the app, which bumps token_version and
 *  is followed by the re-login the app forces); refusing it locked that user
 *  out for the whole 15-minute window. A token with no readable iat (0) is old
 *  by definition. A marker without a timestamp (never written by this code,
 *  kept for robustness) revokes unconditionally. */
export function issuedBeforeMark(iatSec: number | undefined, mark: unknown): boolean {
  const at = (mark as RevokedMark | null | undefined)?.at;
  if (typeof at !== "number") return true;
  return (iatSec ?? 0) < Math.floor(at / 1000);
}

/** True when the device marker is present, or the user marker is present
 *  and the token predates it. A Redis error reads as "not revoked" (cacheGet
 *  returns null on failure) — see the fail-open note above. */
export async function isRevoked(
  userId: string,
  deviceId: string,
  iatSec?: number,
): Promise<boolean> {
  try {
    const [byUser, byDevice] = await Promise.all([
      cacheGet<unknown>(revokedUserKey(userId)),
      deviceId ? cacheGet<unknown>(revokedDeviceKey(deviceId)) : Promise.resolve(null),
    ]);
    if (byDevice != null) return true;
    return byUser != null && issuedBeforeMark(iatSec, byUser);
  } catch (err) {
    logger.warn({ event: "auth.revocation_check_failed", err: String(err) });
    return false;
  }
}

/**
 * A gate that WOULD have blocked this request, had the route not opted out of
 * it via `ResolveOptions`. Only /api/v1/me (and the routes the walls point at)
 * opt out, so they can tell the client which wall it is standing behind.
 */
export type BypassedWall = "PASSWORD_CHANGE_REQUIRED" | "SUBSCRIPTION_REQUIRED";

export type AuthedContext = {
  userId: string;
  tenantId: string;
  role: string | null;
  permissions: Permission[];
  /** Gates skipped for this request — see BypassedWall. Empty for a cookie
   *  session (middleware.ts already enforced them) and for any route that did
   *  not opt out. Optional so hand-built contexts (tests, jobs) stay valid. */
  walls?: readonly BypassedWall[];
  /** Bearer only: the auth_devices row the access token names (for
   *  device-bound operations such as push-token ownership). */
  deviceId?: string | null;
  /** Cookie only: the platform admin impersonating this owner, if any.
   *  Such a session is read-only (SEC-21). */
  impersonatedBy?: string | null;
};

export type AuthedBranchContext = AuthedContext & {
  branchId: string;
  branchName: string;
  isPrimaryBranch: boolean;
  /** Every branch this user can switch to right now. Useful for sending the
   *  current allow-list back to the client without an extra round-trip. */
  allowedBranchIds: string[];
};

/** Resolve session and require an authenticated user with a tenant. */
/**
 * Resolve the caller from EITHER transport.
 *
 * `Authorization: Bearer <jwt>` is checked first — that is the native client.
 * Anything else falls through to the Auth.js cookie session, so the web app's
 * behaviour is bit-for-bit unchanged: no header means the original code path.
 *
 * This is the single place the two planes meet. Every one of the 165 route
 * handlers inherits bearer support from here without being touched, because
 * they all go through requireTenant / requirePermission / requireTenantWithBranch.
 */
type SessionResult =
  | { kind: "none" }
  /** A correctly signed access token whose device or user was revoked since
   *  it was minted (H4). 401, distinct from "none" so the client signs out
   *  instead of retrying the refresh. */
  | { kind: "revoked" }
  | {
      kind: "ok";
      ctx: AuthedContext;
      /** Phase 2 presence — internal plumbing for the heartbeat hook in
       *  requireTenant. Carries just enough to identify WHICH presence
       *  row to touch (mobile device row vs web session row). Never
       *  surfaced to route handlers. */
      _heartbeat?: HeartbeatTransport;
    }
  /** A valid token whose tenant/account state blocks the request. Mirrors the
   *  bodies middleware returns for cookie sessions, so a client handles one
   *  contract regardless of transport. */
  | {
      kind: "blocked";
      code:
        | "TENANT_SUSPENDED"
        | "PASSWORD_CHANGE_REQUIRED"
        | "SUBSCRIPTION_REQUIRED"
        | "IMPERSONATION_READ_ONLY";
      status: 402 | 403;
      /** Human text for the client to show verbatim. Today only the
       *  suspension reason the platform admin typed (Spec 03). */
      detail?: string | null;
    };

export type ResolveOptions = {
  /** Let a caller with the `mcp` (must-change-password) claim through. The
   *  change-password route sets this — it is the one request such a user must
   *  be able to make, exactly as middleware.ts exempts /api/account/password
   *  for cookie sessions — and so does /api/v1/me, which has to answer so the
   *  native app can seed a session and route to the change-password screen
   *  instead of stranding the user on login. */
  allowPasswordChangeRequired?: boolean;
  /** Let a caller whose subscription has lapsed (`sub_ok: false`) through.
   *  /api/v1/me and /api/billing/me set this: the web still renders the
   *  billing page under a lapsed subscription (only API writes 402), and the
   *  native billing screen needs the same two reads to render at all. */
  allowSubscriptionRequired?: boolean;
};

async function resolveSession(opts: ResolveOptions = {}): Promise<SessionResult> {
  const h = await headers();
  const bearer = bearerFromHeader(h.get("authorization"));
  if (bearer) {
    // A collections ingest token (`mgi_…`, digital collections 03 §E.1) grants
    // exactly one power — posting bank/wallet messages to its own ingest
    // route — so it may never authenticate a user route. Refused before any
    // JWT parse, and (like any present bearer) never downgraded to the cookie.
    if (bearer.startsWith("mgi_")) return { kind: "none" };
    const claims = await verifyAccessToken(bearer);
    // A present-but-invalid bearer is NOT silently downgraded to the cookie
    // path: that would let an expired native token borrow a browser session
    // that happened to be attached to the same request.
    if (!claims) return { kind: "none" };

    // H4 — instant revocation. Consulted right after the signature check so
    // a revoked device cannot even learn which wall it stands behind.
    if (await isRevoked(claims.sub, claims.did, claims.iat)) {
      logger.info({
        event: "native_auth.access_revoked",
        userId: claims.sub,
        deviceId: claims.did || null,
      });
      return { kind: "revoked" };
    }

    // SEC-02 / SEC-14 — the token's claims are a SNAPSHOT from mint time.
    // Authorization is decided from the authoritative state instead
    // (resolveTenantContext: membership, role, permissions, token_version,
    // suspension, must-change-password, subscription — cached ≤ 60 s in
    // Redis and busted by every path that changes any of them):
    //   - token_version moved on (password change / reset, owner or admin
    //     reset, demotion, revoke-all, 2FA toggle) → 401 REVOKED;
    //   - membership gone, or moved to another tenant (staff removed /
    //     self-deleted) → 401 REVOKED;
    //   - role and permissions come from the DB, never from the token.
    let live: Awaited<ReturnType<typeof resolveTenantContext>>;
    try {
      live = await resolveTenantContext(claims.sub);
    } catch (err) {
      logger.error({ event: "native_auth.context_failed", err: String(err) });
      return { kind: "none" };
    }
    if (!live.tenantId || live.tenantId !== claims.tenantId || live.tokenVersion !== claims.tv) {
      logger.info({
        event: "native_auth.access_stale",
        userId: claims.sub,
        reason: !live.tenantId
          ? "no_membership"
          : live.tenantId !== claims.tenantId
            ? "tenant_changed"
            : "token_version",
      });
      return { kind: "revoked" };
    }

    // middleware.ts applies these three gates to cookie sessions and skips
    // them for bearer requests, because the edge runtime cannot verify the
    // token. They are enforced here instead, in the same order, from the
    // LIVE state (not the token's susp / mcp / sub_ok snapshot).
    const walled = applyWalls(
      {
        suspended: !!live.tenantSuspendedAt,
        suspendedReason: live.tenantSuspendedReason,
        mustChangePassword: live.mustChangePassword,
        subscriptionActive: live.subscriptionAccessActive,
      },
      opts,
      h.get("x-matgary-method") ?? "",
    );
    if (walled.kind === "blocked") return walled;

    return {
      kind: "ok",
      ctx: {
        userId: claims.sub,
        tenantId: live.tenantId,
        role: live.role,
        permissions: live.permissions,
        walls: walled.walls,
        deviceId: claims.did || null,
      },
      // Internal — consumed by requireTenant to fire the presence heartbeat.
      // Not part of the public AuthedContext shape to prevent handlers
      // from poking at it.
      _heartbeat: {
        kind: "bearer",
        deviceId: claims.did ?? null,
      },
    };
  }

  // Cookie session. `auth()` runs the Node jwt callback (lib/auth.ts
  // refreshJwtClaims), which re-derives every claim from the authoritative
  // state and logs the session out on a token_version mismatch, a removed
  // membership, or a dead impersonation. The walls below are therefore
  // decided on FRESH claims — middleware.ts only ever sees the claims frozen
  // in the cookie (the edge has no DB), which is why a suspended store's old
  // cookie used to keep full access (SEC-02).
  const session = await auth();
  if (!session?.user?.id || !session.user.tenantId) return { kind: "none" };
  const method = h.get("x-matgary-method") ?? "";
  const walled = applyWalls(
    {
      suspended: !!session.user.tenantSuspendedAt,
      suspendedReason: session.user.tenantSuspendedReason ?? null,
      mustChangePassword: !!session.user.mustChangePassword,
      subscriptionActive: session.user.subscriptionAccessActive !== false,
    },
    opts,
    method,
  );
  if (walled.kind === "blocked") return walled;

  // SEC-21 — an impersonation session (a platform admin viewing the owner's
  // store) is READ-ONLY. Every mutating request through requireTenant is
  // refused; the admin's way out (/api/admin/impersonation/exit) does not go
  // through here. Account-security routes additionally refuse impersonation
  // on every method (forbidDuringImpersonation).
  if (session.impersonation) {
    const isRead = method === "GET" || method === "HEAD";
    if (!isRead) {
      logger.warn({
        event: "impersonation.write_blocked",
        adminId: session.impersonation.adminId,
        sessionId: session.impersonation.sessionId,
        tenantId: session.user.tenantId,
        method,
        path: h.get("x-matgary-path") ?? null,
      });
      void auditImpersonationBlock(session.impersonation, session.user.tenantId, method, h);
      return { kind: "blocked", code: "IMPERSONATION_READ_ONLY", status: 403 };
    }
  }

  return {
    kind: "ok",
    ctx: {
      userId: session.user.id,
      tenantId: session.user.tenantId,
      role: session.user.role,
      permissions: (session.user.permissions ?? []) as Permission[],
      walls: walled.walls,
      impersonatedBy: session.impersonation?.adminId ?? null,
    },
    _heartbeat: {
      kind: "cookie",
      userAgent: h.get("user-agent"),
    },
  };
}

interface WallState {
  suspended: boolean;
  suspendedReason: string | null;
  mustChangePassword: boolean;
  subscriptionActive: boolean;
}

type WallVerdict =
  | {
      kind: "blocked";
      code: "TENANT_SUSPENDED" | "PASSWORD_CHANGE_REQUIRED" | "SUBSCRIPTION_REQUIRED";
      status: 402 | 403;
      detail?: string | null;
    }
  | { kind: "pass"; walls: BypassedWall[] };

/** The three account walls, shared by both transports. Pure. */
export function applyWalls(state: WallState, opts: ResolveOptions, method: string): WallVerdict {
  if (state.suspended) {
    // The reason rides on the 403 body so a client with no NextAuth session
    // (native) can show it too.
    return { kind: "blocked", code: "TENANT_SUSPENDED", status: 403, detail: state.suspendedReason };
  }
  const walls: BypassedWall[] = [];
  if (state.mustChangePassword) {
    if (!opts.allowPasswordChangeRequired) {
      return { kind: "blocked", code: "PASSWORD_CHANGE_REQUIRED", status: 403 };
    }
    walls.push("PASSWORD_CHANGE_REQUIRED");
  }
  if (!state.subscriptionActive) {
    // Expired store = read-only: it can still browse (GET/HEAD), every write
    // gets 402. The method comes from middleware (x-matgary-method), never
    // the client.
    const isRead = method === "GET" || method === "HEAD";
    if (!opts.allowSubscriptionRequired && !isRead) {
      return { kind: "blocked", code: "SUBSCRIPTION_REQUIRED", status: 402 };
    }
    walls.push("SUBSCRIPTION_REQUIRED");
  }
  return { kind: "pass", walls };
}

async function auditImpersonationBlock(
  imp: { adminId: string; sessionId: string },
  tenantId: string,
  method: string,
  h: Headers,
): Promise<void> {
  try {
    const { logAuditEvent } = await import("@/lib/admin/audit");
    await logAuditEvent({
      adminId: imp.adminId,
      action: "impersonate.write_blocked",
      targetKind: "tenant",
      targetId: tenantId,
      ip: null,
      userAgent: h.get("user-agent"),
      after: { sessionId: imp.sessionId, method, path: h.get("x-matgary-path") ?? null },
    });
  } catch {
    /* audit is best-effort here; the request is already refused */
  }
}

/**
 * SEC-21 — refuse a request made from an impersonation session outright
 * (any method). For the account-security surface — password, 2FA, export,
 * store deletion, store handle, sessions — which an impersonating admin must
 * never touch, not even to read. Returns a response to send, or null.
 */
export async function forbidDuringImpersonation(): Promise<NextResponse | null> {
  const h = await headers();
  if (bearerFromHeader(h.get("authorization"))) return null; // native: never impersonated
  const session = await auth();
  if (!session?.impersonation) return null;
  logger.warn({
    event: "impersonation.account_route_blocked",
    adminId: session.impersonation.adminId,
    path: h.get("x-matgary-path") ?? null,
  });
  return NextResponse.json({ error: "IMPERSONATION_FORBIDDEN" }, { status: 403 });
}

export async function requireTenant(opts: ResolveOptions = {}): Promise<
  | { ok: true; ctx: AuthedContext }
  | { ok: false; response: NextResponse }
> {
  // Open the per-request ALS scope so every downstream log line carries
  // the request id (+ tenantId/userId once we know them).
  await ensureRequestContext();
  const r = await resolveSession(opts);
  if (r.kind === "none") {
    return { ok: false, response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) };
  }
  if (r.kind === "revoked") {
    return { ok: false, response: NextResponse.json({ error: "REVOKED" }, { status: 401 }) };
  }
  if (r.kind === "blocked") {
    return {
      ok: false,
      response: NextResponse.json(
        r.detail ? { error: r.code, detail: r.detail } : { error: r.code },
        { status: r.status },
      ),
    };
  }
  setRequestContext({ tenantId: r.ctx.tenantId, userId: r.ctx.userId });
  // Phase 2 presence — fire-and-forget. touchHeartbeat() swallows every
  // error internally; a DB blip on a presence write must never fail an
  // authenticated request. Throttled to one UPDATE per 60s per row by the
  // SQL itself; this call is cheap on the throttled path.
  if (r._heartbeat) {
    void touchHeartbeat(r.ctx.userId, r.ctx.tenantId, r._heartbeat);
  }
  return { ok: true, ctx: r.ctx };
}

/**
 * Require a logged-in user with at least one of the given permissions.
 * Owner role bypasses the check (owns everything in their tenant).
 */
export async function requirePermission(perm: Permission): Promise<
  | { ok: true; ctx: AuthedContext }
  | { ok: false; response: NextResponse }
> {
  const auth = await requireTenant();
  if (!auth.ok) return auth;
  if (!can(auth.ctx, perm)) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    };
  }
  return auth;
}

/**
 * Like `requireTenant`, but also resolves the active branch from the
 * `mg.branch` cookie (with primary-branch fallback). Use this for any
 * route that records or reads branch-scoped data — sales, expenses,
 * attendance, per-branch inventory.
 *
 * Returns 403 NO_BRANCH_ACCESS only when the user genuinely has zero
 * accessible branches (a misconfigured staff row); the migration guarantees
 * every tenant has a primary branch, so owners never hit this. A native
 * caller whose X-Branch-Id names a branch it cannot use (unknown, foreign,
 * deactivated) gets 400 INVALID_BRANCH instead of a silent primary swap —
 * see resolveActiveBranchResult.
 */
export async function requireTenantWithBranch(opts: ResolveOptions = {}): Promise<
  | { ok: true; ctx: AuthedBranchContext }
  | { ok: false; response: NextResponse }
> {
  const r = await requireTenant(opts);
  if (!r.ok) return r;
  const res = await resolveActiveBranchResult(r.ctx);
  if (!res.ok) {
    return {
      ok: false,
      response: NextResponse.json({ error: res.error }, { status: res.status }),
    };
  }
  const branch = res.branch;
  return {
    ok: true,
    ctx: {
      ...r.ctx,
      branchId: branch.branchId,
      branchName: branch.branchName,
      isPrimaryBranch: branch.isPrimary,
      allowedBranchIds: branch.allowedBranchIds,
    },
  };
}

export type { BranchContext };

/**
 * `requirePermission`, for routes that also need the active branch.
 *
 * Every branch-scoped WRITE — sales, products, expenses, returns, catalogue —
 * went through requireTenantWithBranch() with no permission check at all,
 * because the only permission helper was built on plain requireTenant() and
 * cannot resolve a branch. The web UI was the sole gate. A native client is not
 * the UI, so a staff member without `record_sales` could POST a sale by hand.
 *
 * Enforced by default since staff levels (a denial answers 403 and is logged).
 * PERMISSION_ENFORCE_WRITES=0 falls back to audit mode: log and let through.
 */
/**
 * Staff levels (lib/permissions.ts STAFF_LEVELS) made every permission set
 * deliberate, so writes are enforced by default now. PERMISSION_ENFORCE_WRITES=0
 * is the emergency switch back to audit mode (log and let through).
 */
function enforceWrites(): boolean {
  return process.env.PERMISSION_ENFORCE_WRITES !== "0";
}

export async function requirePermissionWithBranch(perm: Permission): Promise<
  | { ok: true; ctx: AuthedBranchContext }
  | { ok: false; response: NextResponse }
> {
  const auth = await requireTenantWithBranch();
  if (!auth.ok) return auth;
  if (can(auth.ctx, perm)) return auth;

  const enforce = enforceWrites();
  logger.warn({
    event: enforce ? "permission.denied" : "permission.would_deny",
    permission: perm,
    userId: auth.ctx.userId,
    tenantId: auth.ctx.tenantId,
    branchId: auth.ctx.branchId,
    role: auth.ctx.role,
    enforced: enforce,
  });
  if (!enforce) return auth;

  return {
    ok: false,
    response: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  };
}

/**
 * `requirePermissionWithBranch`, but ALWAYS enforced: a denial answers 403
 * `{error:"Forbidden"}` whatever PERMISSION_ENFORCE_WRITES says (it is unset in
 * production = audit mode). New permission keys ship enforced from day one —
 * digital collections (03 §B.5): `view_collections`, `confirm_collections`,
 * `manage_collection_accounts`. Owners pass (`can`).
 */
export async function requirePermissionWithBranchEnforced(perm: Permission): Promise<
  | { ok: true; ctx: AuthedBranchContext }
  | { ok: false; response: NextResponse }
> {
  const auth = await requireTenantWithBranch();
  if (!auth.ok) return auth;
  if (can(auth.ctx, perm)) return auth;

  logger.warn({
    event: "permission.denied",
    permission: perm,
    userId: auth.ctx.userId,
    tenantId: auth.ctx.tenantId,
    branchId: auth.ctx.branchId,
    role: auth.ctx.role,
    enforced: true,
  });
  return {
    ok: false,
    response: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
  };
}

/** requirePermission with the same audit-mode switch, for routes without a branch. */
export async function requirePermissionAudited(perm: Permission): Promise<
  | { ok: true; ctx: AuthedContext }
  | { ok: false; response: NextResponse }
> {
  const auth = await requireTenant();
  if (!auth.ok) return auth;
  if (can(auth.ctx, perm)) return auth;

  const enforce = enforceWrites();
  logger.warn({
    event: enforce ? "permission.denied" : "permission.would_deny",
    permission: perm,
    userId: auth.ctx.userId,
    tenantId: auth.ctx.tenantId,
    role: auth.ctx.role,
    enforced: enforce,
  });
  if (!enforce) return auth;
  return { ok: false, response: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
}
