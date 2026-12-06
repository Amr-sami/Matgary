import bcrypt from "bcryptjs";
import { and, eq } from "drizzle-orm";
import { db, withTenant } from "@/lib/db";
import { finishDeviceRevocations, revokeDevicesCreatedBy } from "@/lib/repo/collection-devices";
import { users, tenantMembers, tenants } from "@/lib/db/schema";
import type { Permission } from "@/lib/permissions";
import { ALL_PERMISSIONS } from "@/lib/permissions";
import { deleteTenantUpload } from "@/lib/uploads";
import { normalizeEgyptPhone } from "@/lib/validators/egypt";

export class TeamConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TeamConflictError";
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
  const rows = await db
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
    .where(eq(tenantMembers.tenantId, tenantId));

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

  const [tenant] = await db
    .select({ slug: tenants.slug })
    .from(tenants)
    .where(eq(tenants.id, tenantId))
    .limit(1);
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

  const userId = await db.transaction(async (tx) => {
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
  const [member] = await db
    .select({
      role: tenantMembers.role,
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
    .limit(1);
  if (!member) throw new TeamConflictError("الموظف غير موجود");
  if (member.role === "owner") {
    throw new TeamConflictError("لا يمكن تعديل صلاحيات المالك");
  }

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

  await db
    .update(tenantMembers)
    .set(set)
    .where(
      and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.userId, userId)),
    );

  if (patch.displayName !== undefined) {
    await db
      .update(users)
      .set({ name: patch.displayName.trim() })
      .where(eq(users.id, userId));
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
  const [member] = await db
    .select({
      role: tenantMembers.role,
      profilePhotoPath: tenantMembers.profilePhotoPath,
      idPhotoPath: tenantMembers.idPhotoPath,
    })
    .from(tenantMembers)
    .where(
      and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.userId, userId)),
    )
    .limit(1);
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
  const [member] = await db
    .select({ role: tenantMembers.role })
    .from(tenantMembers)
    .where(
      and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.userId, userId)),
    )
    .limit(1);
  if (!member) throw new TeamConflictError("الموظف غير موجود");
  if (member.role === "owner") {
    throw new TeamConflictError("لا يمكن إعادة تعيين كلمة سر المالك من هنا");
  }

  const passwordHash = await bcrypt.hash(newPassword, 12);
  await db
    .update(users)
    .set({ passwordHash, mustChangePassword: true })
    .where(eq(users.id, userId));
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

  await db.transaction(async (tx) => {
    const [tenant] = await tx
      .select({ slug: tenants.slug })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    if (!tenant) throw new TeamConflictError("المتجر غير موجود");
    if (tenant.slug === handle) return; // no-op

    const [clash] = await tx
      .select({ id: tenants.id })
      .from(tenants)
      .where(eq(tenants.slug, handle))
      .limit(1);
    if (clash) throw new TeamConflictError("اسم تسجيل الدخول مستخدم بالفعل");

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
