import bcrypt from "bcryptjs";
import { and, eq } from "drizzle-orm";
import { db, isTenantSlugTaken, withTenant } from "@/lib/db";
import { finishDeviceRevocations, revokeDevicesCreatedBy } from "@/lib/repo/collection-devices";
import { users, tenantMembers, tenants } from "@/lib/db/schema";
import type { Permission, PermissionPrincipal } from "@/lib/permissions";
import { ALL_PERMISSIONS, OWNER_GRANTED_PERMISSIONS } from "@/lib/permissions";
import {
  bustUserContextCache,
  finishUserRevocation,
  revokeUserSessions,
} from "@/lib/session-revocation";
import { deleteTenantUpload } from "@/lib/uploads";
import { normalizeEgyptPhone } from "@/lib/validators/egypt";

export class TeamConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TeamConflictError";
  }
}

/** SEC-11 — the actor is not allowed to do this to this member. 403. */
export class TeamForbiddenError extends Error {
  code: string;
  constructor(code: string) {
    super(code);
    this.name = "TeamForbiddenError";
    this.code = code;
  }
}

// ─── SEC-11: who may manage whom ─────────────────────────────────────────
//
// `manage_team` used to be a master key: its holder could grant itself any
// permission, mint full-permission accounts, reset an admin-level peer's
// password and log in as them. The rules now (documented choice — owner-only
// for everything that changes what an account can DO or who can log in as
// it; a store manager keeps day-to-day staff admin):
//
//   * Only the OWNER changes an existing member's permissions.
//   * Only the OWNER resets another member's password.
//   * A non-owner with `manage_team` may still add staff, edit profile
//     fields, and remove staff — but only for members it strictly
//     out-ranks: never itself, never another `manage_team` holder, and never
//     anyone holding a permission the actor does not hold ("admin-level"
//     accounts are protected).
//   * A non-owner may create staff only with permissions it holds itself,
//     and never `manage_team`, `manage_payroll` or an owner-granted key.
//   * Compensation (salary) needs `manage_payroll` (route-level), and nobody
//     but the owner edits their own.

/** Keys only the owner may hand out. */
export const OWNER_ONLY_GRANTS: readonly Permission[] = [
  "manage_team",
  "manage_payroll",
  ...OWNER_GRANTED_PERMISSIONS,
];

export interface TeamActor extends PermissionPrincipal {
  userId: string;
}

export interface ManagedMember {
  userId: string;
  role: string;
  permissions: Permission[];
}

/** Read a member's role + permissions for an authorization decision. */
export async function getManagedMember(
  tenantId: string,
  userId: string,
): Promise<ManagedMember | null> {
  const [m] = await withTenant(tenantId, (tx) =>
    tx
    .select({ role: tenantMembers.role, permissions: tenantMembers.permissions })
    .from(tenantMembers)
    .where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.userId, userId)))
    .limit(1),
  );
  if (!m) return null;
  return { userId, role: m.role, permissions: (m.permissions ?? []) as Permission[] };
}

/** Pure: may `actor` edit / remove / test-login `target`? */
export function canManageMember(actor: TeamActor, target: ManagedMember): boolean {
  if (target.role === "owner") return false; // nobody manages the owner here
  if (actor.role === "owner") return true;
  if (target.userId === actor.userId) return false;
  if (target.permissions.includes("manage_team")) return false;
  return target.permissions.every((p) => actor.permissions.includes(p));
}

/** Pure: may `actor` grant exactly `perms` (on create)? */
export function canGrantPermissions(actor: TeamActor, perms: readonly Permission[]): boolean {
  if (actor.role === "owner") return true;
  return perms.every((p) => !OWNER_ONLY_GRANTS.includes(p) && actor.permissions.includes(p));
}

/** A2-17 — a staff photo path must be one /api/uploads/team minted for THIS
 *  tenant (`<tenantId>/<uuid>.<jpg|png|webp>`), never an arbitrary file in
 *  the tenant's folder (product images live under `<tenantId>/products/`). */
export function isTeamUploadPath(tenantId: string, p: string): boolean {
  const re = /^([0-9a-f-]{36})\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/i;
  const m = re.exec(p);
  return !!m && m[1].toLowerCase() === tenantId.toLowerCase();
}

function assertPhotoPaths(
  tenantId: string,
  input: { profilePhotoPath?: string | null; idPhotoPath?: string | null },
): void {
  for (const v of [input.profilePhotoPath, input.idPhotoPath]) {
    if (v != null && v !== "" && !isTeamUploadPath(tenantId, v)) {
      throw new TeamConflictError("مسار الصورة غير صالح");
    }
  }
}

function samePermissionSet(a: readonly string[], b: readonly string[]): boolean {
  const sa = new Set(a);
  const sb = new Set(b);
  return sa.size === sb.size && [...sa].every((x) => sb.has(x));
}

/**
 * Throw TeamForbiddenError unless `actor` may apply `patch` to `target`.
 * A permissions field equal to the member's current set is not a change
 * (clients resend it with profile edits).
 */
export function assertMayUpdateMember(
  actor: TeamActor,
  target: ManagedMember,
  patch: { permissions?: Permission[] },
): void {
  if (!canManageMember(actor, target)) throw new TeamForbiddenError("CANNOT_MANAGE_MEMBER");
  if (patch.permissions !== undefined && actor.role !== "owner") {
    const clean = patch.permissions.filter((p) => ALL_PERMISSIONS.includes(p));
    if (!samePermissionSet(clean, target.permissions)) {
      throw new TeamForbiddenError("OWNER_ONLY_PERMISSIONS");
    }
  }
}

export interface TeamMemberDto {
  userId: string;
  /** Synthetic email used as the login identifier (e.g. "ahmed@elhenawystore"). */
  loginEmail: string;
  /** Username portion to the left of "@" — what the owner typed. */
  username: string;
  displayName: string;
  role: string;
  permissions: Permission[];
  mustChangePassword: boolean;
  joinedAt: Date;
  phone: string | null;
  nationalId: string | null;
  address: string | null;
  /** Relative path under uploads/. Display via /api/uploads/team/<path>. */
  profilePhotoPath: string | null;
  idPhotoPath: string | null;
  /** Multi-store: each staff member is locked to ONE branch. NULL on the
   *  owner row means "implicit access to every branch". */
  branchId: string | null;
}

/**
 * Build the synthetic login email for a sub-account. Local part is the
 * username, domain is the tenant slug. The slug is URL-safe so it's also a
 * valid email-domain string. We don't claim the address actually receives
 * mail — it's an opaque identifier the cashier types into the login form.
 */
export function buildLoginEmail(username: string, tenantSlug: string): string {
  return `${username.trim().toLowerCase()}@${tenantSlug}`;
}

export function splitLoginEmail(email: string): { username: string; domain: string } {
  const at = email.lastIndexOf("@");
  if (at < 0) return { username: email, domain: "" };
  return { username: email.slice(0, at), domain: email.slice(at + 1) };
}

export async function listTeamMembers(
  tenantId: string,
  /** When set, return only members who can access that branch — owner role
   *  always counts (implicit access), staff must have the branch on their
   *  branch_ids list. Null = every member in the tenant. */
  branchId?: string | null,
): Promise<TeamMemberDto[]> {
  const rows = await withTenant(tenantId, (tx) =>
    tx
    .select({
      userId: users.id,
      email: users.email,
      name: users.name,
      mustChangePassword: users.mustChangePassword,
      role: tenantMembers.role,
      permissions: tenantMembers.permissions,
      displayName: tenantMembers.displayName,
      joinedAt: tenantMembers.joinedAt,
      phone: tenantMembers.phone,
      nationalId: tenantMembers.nationalId,
      address: tenantMembers.address,
      profilePhotoPath: tenantMembers.profilePhotoPath,
      idPhotoPath: tenantMembers.idPhotoPath,
      branchId: tenantMembers.branchId,
    })
    .from(tenantMembers)
    .innerJoin(users, eq(users.id, tenantMembers.userId))
    .where(eq(tenantMembers.tenantId, tenantId)),
  );

  // Multi-store: branch filter shows only staff at that branch (owner is
  // always visible — they own every branch).
  const filtered = branchId
    ? rows.filter((r) => r.role === "owner" || r.branchId === branchId)
    : rows;

  return filtered.map((r) => {
    const { username } = splitLoginEmail(r.email);
    return {
      userId: r.userId,
      loginEmail: r.email,
      username,
      displayName: r.displayName ?? r.name ?? username,
      role: r.role,
      permissions: r.permissions as Permission[],
      mustChangePassword: r.mustChangePassword,
      joinedAt: r.joinedAt,
      phone: r.phone,
      nationalId: r.nationalId,
      address: r.address,
      profilePhotoPath: r.profilePhotoPath,
      idPhotoPath: r.idPhotoPath,
      branchId: r.branchId,
    };
  });
}

export interface AddTeamMemberInput {
  username: string;
  displayName: string;
  password: string;
  permissions: Permission[];
  phone?: string | null;
  nationalId?: string | null;
  address?: string | null;
  profilePhotoPath?: string | null;
  idPhotoPath?: string | null;
  /** Multi-store: the single branch this staff member works at. Required
   *  for staff. Owner ignores. */
  branchId: string;
}

export async function addTeamMember(
  tenantId: string,
  input: AddTeamMemberInput,
): Promise<{ userId: string; loginEmail: string }> {
  const username = input.username.trim().toLowerCase();
  if (!/^[a-z0-9._-]{2,40}$/.test(username)) {
    throw new TeamConflictError(
      "اسم المستخدم: حروف إنجليزية صغيرة أو أرقام أو . _ - فقط (٢-٤٠ حرف)",
    );
  }

  // Sanitize permissions to known keys only — defense against client tampering.
  const cleanPerms = input.permissions.filter((p) => ALL_PERMISSIONS.includes(p));
  assertPhotoPaths(tenantId, input);

  const [tenant] = await withTenant(tenantId, (tx) =>
    tx
    .select({ slug: tenants.slug })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1),
  );
  if (!tenant) throw new TeamConflictError("المتجر غير موجود");

  const loginEmail = buildLoginEmail(username, tenant.slug);

  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, loginEmail))
    .limit(1);
  if (existing) {
    throw new TeamConflictError("اسم المستخدم مستخدم بالفعل في هذا المتجر");
  }

  const passwordHash = await bcrypt.hash(input.password, 12);

  const userId = await withTenant(tenantId, async (tx) => {
    const [u] = await tx
      .insert(users)
      .values({
        email: loginEmail,
        name: input.displayName.trim(),
        passwordHash,
        mustChangePassword: true,
      })
      .returning({ id: users.id });

    // Phone is normalised to canonical +20 form on write so reports + lookups
    // don't have to deal with mixed national/international shapes. We accept
    // anything that round-trips through the normaliser; if the operator
    // typed nonsense the field is stored as null rather than rejected — staff
    // records routinely have missing phones.
    const phoneNormalised = normalizeEgyptPhone(input.phone) ?? null;

    if (!/^[0-9a-f-]{36}$/i.test(input.branchId)) {
      throw new TeamConflictError("الفرع غير صحيح");
    }

    await tx.insert(tenantMembers).values({
      tenantId,
      userId: u.id,
      role: "staff",
      permissions: cleanPerms,
      displayName: input.displayName.trim(),
      phone: phoneNormalised,
      nationalId: input.nationalId?.trim() || null,
      address: input.address?.trim() || null,
      profilePhotoPath: input.profilePhotoPath ?? null,
      idPhotoPath: input.idPhotoPath ?? null,
      branchId: input.branchId,
    });

    return u.id;
  });

  return { userId, loginEmail };
}

export interface UpdateMemberPatch {
  permissions?: Permission[];
  displayName?: string;
  phone?: string | null;
  nationalId?: string | null;
  address?: string | null;
  /** Pass null to clear, undefined to leave alone, string to replace. */
  profilePhotoPath?: string | null;
  idPhotoPath?: string | null;
  /** Move the staff member to a different branch. Caller must pre-validate
   *  the id belongs to the tenant. Omit to leave alone. */
  branchId?: string;
}

export async function updateMemberPermissions(
  tenantId: string,
  userId: string,
  patch: UpdateMemberPatch,
): Promise<void> {
  // Refuse to touch the tenant's owner (role-protected).
  const [member] = await withTenant(tenantId, (tx) =>
    tx
    .select({
      role: tenantMembers.role,
      permissions: tenantMembers.permissions,
      profilePhotoPath: tenantMembers.profilePhotoPath,
      idPhotoPath: tenantMembers.idPhotoPath,
    })
    .from(tenantMembers)
    .where(
      and(
        eq(tenantMembers.tenantId, tenantId),
        eq(tenantMembers.userId, userId),
      ),
    )
    .limit(1),
  );
  if (!member) throw new TeamConflictError("الموظف غير موجود");
  if (member.role === "owner") {
    throw new TeamConflictError("لا يمكن تعديل صلاحيات المالك");
  }
  const before = (member.permissions ?? []) as Permission[];
  assertPhotoPaths(tenantId, patch);

  const cleanPerms = patch.permissions
    ? patch.permissions.filter((p) => ALL_PERMISSIONS.includes(p))
    : undefined;

  const set: Record<string, unknown> = {};
  if (cleanPerms) set.permissions = cleanPerms;
  if (patch.displayName !== undefined) set.displayName = patch.displayName.trim();
  if (patch.phone !== undefined) {
    const v = patch.phone?.toString().trim();
    // Normalise to canonical +20 form. Empty / invalid → null (we don't
    // refuse the patch since phone is optional, just skip storing junk).
    set.phone = v ? (normalizeEgyptPhone(v) ?? null) : null;
  }
  if (patch.nationalId !== undefined) {
    const v = patch.nationalId?.toString().trim();
    set.nationalId = v ? v : null;
  }
  if (patch.address !== undefined) {
    const v = patch.address?.toString().trim();
    set.address = v ? v : null;
  }
  if (patch.profilePhotoPath !== undefined) set.profilePhotoPath = patch.profilePhotoPath;
  if (patch.idPhotoPath !== undefined) set.idPhotoPath = patch.idPhotoPath;
  if (patch.branchId !== undefined) {
    if (!/^[0-9a-f-]{36}$/i.test(patch.branchId)) {
      throw new TeamConflictError("الفرع غير صحيح");
    }
    set.branchId = patch.branchId;
  }

  if (Object.keys(set).length === 0) return;

  await withTenant(tenantId, (tx) =>
    tx
      .update(tenantMembers)
      .set(set)
      .where(
        and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.userId, userId)),
      ),
  );

  if (patch.displayName !== undefined) {
    await db
      .update(users)
      .set({ name: patch.displayName.trim() })
      .where(eq(users.id, userId));
  }

  // SEC-14 — a permission taken away must stop working on every live
  // session NOW: revoke them all (both transports). A pure grant only needs
  // the cached context dropped (the next request reads the new set).
  if (cleanPerms && before.some((p) => !cleanPerms.includes(p))) {
    await revokeUserSessions(userId, "permissions_reduced");
  } else {
    await bustUserContextCache(userId);
  }

  // Best-effort cleanup of replaced/cleared photo files.
  if (
    patch.profilePhotoPath !== undefined &&
    member.profilePhotoPath &&
    member.profilePhotoPath !== patch.profilePhotoPath
  ) {
    await deleteTenantUpload(tenantId, member.profilePhotoPath);
  }
  if (
    patch.idPhotoPath !== undefined &&
    member.idPhotoPath &&
    member.idPhotoPath !== patch.idPhotoPath
  ) {
    await deleteTenantUpload(tenantId, member.idPhotoPath);
  }
}

export async function removeTeamMember(
  tenantId: string,
  userId: string,
): Promise<void> {
  const [member] = await withTenant(tenantId, (tx) =>
    tx
    .select({
      role: tenantMembers.role,
      profilePhotoPath: tenantMembers.profilePhotoPath,
      idPhotoPath: tenantMembers.idPhotoPath,
    })
    .from(tenantMembers)
    .where(
      and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.userId, userId)),
    )
    .limit(1),
  );
  if (!member) return;
  if (member.role === "owner") {
    throw new TeamConflictError("لا يمكن حذف المالك");
  }

  // In the member's tenant: collection_ingest_devices is FORCE-RLS (0082),
  // so the device revocation below sees nothing outside withTenant.
  const revokedDevices = await withTenant(tenantId, async (tx) => {
    await tx
      .delete(tenantMembers)
      .where(
        and(
          eq(tenantMembers.tenantId, tenantId),
          eq(tenantMembers.userId, userId),
        ),
      );
    // Digital collections (doc 15 spec 07 §4.11): the ingest devices this
    // member registered are revoked `user_removed` in the same transaction,
    // before the user row goes (created_by_user_id would go NULL).
    const revoked = await revokeDevicesCreatedBy(tx, tenantId, userId);
    // Also delete the user — sub-accounts are scoped to one tenant in v1.
    await tx.delete(users).where(eq(users.id, userId));
    return revoked;
  });
  // After the commit: drop the cached tokens, purge their raw messages.
  await finishDeviceRevocations(tenantId, revokedDevices);
  // SEC-14 — every session of the removed account dies now: the cached
  // context (which still names the tenant) is busted and live native access
  // tokens are marked revoked. (auth_devices rows went with the user row.)
  await finishUserRevocation(userId, "member_removed");

  // Best-effort photo cleanup outside the transaction (filesystem is not txnal).
  if (member.profilePhotoPath) {
    await deleteTenantUpload(tenantId, member.profilePhotoPath);
  }
  if (member.idPhotoPath) {
    await deleteTenantUpload(tenantId, member.idPhotoPath);
  }
}

/**
 * Owner-initiated password reset for a sub-account: writes a new hash and
 * forces the employee to set their own on next login.
 */
export async function resetMemberPassword(
  tenantId: string,
  userId: string,
  newPassword: string,
): Promise<void> {
  const [member] = await withTenant(tenantId, (tx) =>
    tx
    .select({ role: tenantMembers.role })
    .from(tenantMembers)
    .where(
      and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.userId, userId)),
    )
    .limit(1),
  );
  if (!member) throw new TeamConflictError("الموظف غير موجود");
  if (member.role === "owner") {
    throw new TeamConflictError("لا يمكن إعادة تعيين كلمة سر المالك من هنا");
  }

  const passwordHash = await bcrypt.hash(newPassword, 12);
  await db
    .update(users)
    .set({ passwordHash, mustChangePassword: true })
    .where(eq(users.id, userId));
  // SEC-14 / F-02 — the reset exists because a device or session is
  // suspected compromised: kill every session (web cookie, native access and
  // refresh tokens) of that account.
  await revokeUserSessions(userId, "owner_password_reset");
}

/**
 * Owner-initiated rename of the store handle (slug). Updates tenants.slug
 * AND every staff user's email (which is `username@old-slug` → `username@new-slug`)
 * in one transaction. The owner's own real email is left alone.
 */
export async function renameStoreHandle(
  tenantId: string,
  newHandle: string,
): Promise<void> {
  const handle = newHandle.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(handle) || handle.length > 40) {
    throw new TeamConflictError("اسم تسجيل الدخول غير صالح");
  }

  await withTenant(tenantId, async (tx) => {
    const [tenant] = await tx
      .select({ slug: tenants.slug })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    if (!tenant) throw new TeamConflictError("المتجر غير موجود");
    if (tenant.slug === handle) return; // no-op

    // Other stores' handles are invisible inside this tenant's context:
    // ask the boolean SECURITY DEFINER check (0088).
    if (await isTenantSlugTaken(handle, tx)) throw new TeamConflictError("اسم تسجيل الدخول مستخدم بالفعل");

    // Move every staff email from the old @slug to the new one. Owner accounts
    // keep their real email — skip them by checking role.
    const staff = await tx
      .select({
        userId: tenantMembers.userId,
        role: tenantMembers.role,
        email: users.email,
      })
      .from(tenantMembers)
      .innerJoin(users, eq(users.id, tenantMembers.userId))
      .where(eq(tenantMembers.tenantId, tenantId));

    for (const m of staff) {
      if (m.role === "owner") continue;
      const { username } = splitLoginEmail(m.email);
      const newEmail = buildLoginEmail(username, handle);
      await tx
        .update(users)
        .set({ email: newEmail })
        .where(eq(users.id, m.userId));
    }

    await tx.update(tenants).set({ slug: handle }).where(eq(tenants.id, tenantId));
  });
}

/**
 * Self-service password change. Verifies current password, updates hash,
 * clears must_change_password.
 */
export async function changeOwnPassword(
  userId: string,
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  const [user] = await db
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!user || !user.passwordHash) {
    throw new TeamConflictError("المستخدم غير موجود");
  }

  const ok = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!ok) throw new TeamConflictError("كلمة السر الحالية غير صحيحة");

  const newHash = await bcrypt.hash(newPassword, 12);
  await db
    .update(users)
    .set({ passwordHash: newHash, mustChangePassword: false })
    .where(eq(users.id, userId));
}
