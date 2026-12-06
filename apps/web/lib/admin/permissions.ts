// Admin role catalog + guards used by every /api/admin/* route.
//
// Three roles: super_admin (all powers), ops_admin (read-only on tenants +
// extend-trial; no admin mgmt, no plan edits, no impersonation) and it_admin
// (the IT dashboard only: health, latency, errors, integrations, renewals).

import { NextResponse } from "next/server";
import { resolveSessionFromCookies, type ResolvedAdminSession } from "./session";

export type AdminRole = "super_admin" | "ops_admin" | "it_admin";

export type AdminPermission =
  | "tenant.read"
  | "tenant.suspend"
  | "tenant.extend_trial"
  | "tenant.impersonate"
  // Super-admin only: reset the owner's password. A reset bumps their token
  // version (sign out everywhere) and sets must_change_password so the next
  // login forces a rotation. Deliberately gated separately from suspend/trial
  // so an ops admin cannot take over an owner's account.
  | "tenant.reset_owner_password"
  | "plan.read"
  | "plan.update"
  | "admin.read"
  | "admin.manage"
  | "broadcast.read"
  | "broadcast.manage"
  | "audit.read"
  // IT dashboard (/admin/it): read everything there; manage the renewals list.
  | "it.read"
  | "it.manage";

const SUPER_ADMIN_PERMS = new Set<AdminPermission>([
  "tenant.read",
  "tenant.suspend",
  "tenant.extend_trial",
  "tenant.impersonate",
  "tenant.reset_owner_password",
  "plan.read",
  "plan.update",
  "admin.read",
  "admin.manage",
  "broadcast.read",
  "broadcast.manage",
  "audit.read",
  "it.read",
  "it.manage",
]);

const IT_ADMIN_PERMS = new Set<AdminPermission>(["it.read", "it.manage"]);

const OPS_ADMIN_PERMS = new Set<AdminPermission>([
  "tenant.read",
  "tenant.extend_trial",
  "plan.read",
  "broadcast.read",
  "audit.read",
]);

export function roleHas(role: AdminRole, permission: AdminPermission): boolean {
  const perms =
    role === "super_admin" ? SUPER_ADMIN_PERMS : role === "it_admin" ? IT_ADMIN_PERMS : OPS_ADMIN_PERMS;
  return perms.has(permission);
}

export type RequireResult =
  | { ok: true; session: ResolvedAdminSession }
  | { ok: false; response: NextResponse; reason?: "MUST_ROTATE" | "MFA_REQUIRED" };

export interface RequireOptions {
  /** Let a session whose admin still carries `must_rotate` through. Only the
   *  handful of routes the rotation screen itself needs set this:
   *  auth/rotate-password, auth/logout and GET account. Everything else gets
   *  a 403 MUST_ROTATE — the same wall the /admin pages put up with their
   *  redirect to /admin/account/password?required=1 (doc 14 §10 B2). */
  allowMustRotate?: boolean;
  /** SEC-22 — let a session that has not proved a TOTP code through. Only
   *  the MFA enrolment endpoints and logout set this. */
  allowMfaPending?: boolean;
}

function mfaRequiredResponse(): NextResponse {
  return NextResponse.json(
    { error: "MFA_REQUIRED", redirectTo: "/admin/account/mfa" },
    { status: 403 },
  );
}

function mustRotateResponse(): NextResponse {
  return NextResponse.json(
    { error: "MUST_ROTATE", redirectTo: "/admin/account/password?required=1" },
    { status: 403 },
  );
}

/** Resolve the admin session and return it. When there's no session, returns
 *  a hard 404 — the URL space stays invisible to non-admins (spec §2.5).
 *  When the admin must rotate their password, returns 403 MUST_ROTATE unless
 *  the caller opted in with `allowMustRotate`. */
export async function requireAdmin(opts: RequireOptions = {}): Promise<RequireResult> {
  const session = await resolveSessionFromCookies();
  if (!session) {
    return { ok: false, response: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  }
  // SEC-22 — two-factor wall first: nothing — not even the password
  // rotation — answers until this session has proved an authenticator code
  // (an admin with none enrolled is sent to enrol one).
  if (!session.mfaVerified && !opts.allowMfaPending) {
    return { ok: false, reason: "MFA_REQUIRED", response: mfaRequiredResponse() };
  }
  if (session.mustRotate && !opts.allowMustRotate) {
    return { ok: false, reason: "MUST_ROTATE", response: mustRotateResponse() };
  }
  return { ok: true, session };
}

export async function requireSuperAdmin(opts: RequireOptions = {}): Promise<RequireResult> {
  const r = await requireAdmin(opts);
  if (!r.ok) return r;
  if (r.session.adminRole !== "super_admin") {
    return { ok: false, response: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  }
  return r;
}

export async function requirePermission(
  permission: AdminPermission,
  opts: RequireOptions = {},
): Promise<RequireResult> {
  const r = await requireAdmin(opts);
  if (!r.ok) return r;
  if (!roleHas(r.session.adminRole, permission)) {
    return { ok: false, response: NextResponse.json({ error: "Not found" }, { status: 404 }) };
  }
  return r;
}
