import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { eq, and } from "drizzle-orm";
import { requirePermission } from "@/lib/api/auth-helpers";
import {
  assertMayUpdateMember,
  canManageMember,
  getManagedMember,
  removeTeamMember,
  TeamConflictError,
  TeamForbiddenError,
  updateMemberPermissions,
} from "@/lib/repo/team";
import { ALL_PERMISSIONS, type Permission } from "@/lib/permissions";
import { logActivity } from "@/lib/repo/activity";
import { bustBranchAllowListCache } from "@/lib/api/branch-context";
import { withTenant } from "@/lib/db";
import { branches } from "@/lib/db/schema";
import { validationErrorResponse } from "@/lib/api/validation";
import { zText } from "@/lib/validation/schemas";
import { isUuidParam } from "@/lib/api/id-param";

const patchSchema = z.object({
  displayName: zText(80, 1).optional(),
  permissions: z
    .array(z.enum(ALL_PERMISSIONS as [Permission, ...Permission[]]))
    .optional(),
  phone: zText(40).nullable().optional(),
  nationalId: zText(40).nullable().optional(),
  address: zText(255).nullable().optional(),
  profilePhotoPath: zText(255).nullable().optional(),
  idPhotoPath: zText(255).nullable().optional(),
  branchId: z.string().uuid().optional(),
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  const r = await requirePermission("manage_team");
  if (!r.ok) return r.response;
  const { userId } = await params;
  // Malformed id → 404 like an unknown one (a uuid cast error was a 500).
  if (!isUuidParam(userId)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body = await req.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  // SEC-11 — only the owner changes permissions; a non-owner manager may
  // only touch members it strictly out-ranks (never itself, never another
  // manage_team holder, never an "admin-level" account).
  const target = await getManagedMember(r.ctx.tenantId, userId);
  if (!target) {
    return NextResponse.json({ error: "الموظف غير موجود" }, { status: 409 });
  }
  try {
    assertMayUpdateMember({ ...r.ctx }, target, parsed.data);
  } catch (err) {
    if (err instanceof TeamForbiddenError) {
      return NextResponse.json({ error: err.code }, { status: 403 });
    }
    throw err;
  }
  // Multi-store: if the staff member is being moved to a different branch,
  // validate that branch belongs to this tenant — without this an attacker
  // who knows another tenant's branch UUID could attach their staff to it.
  if (parsed.data.branchId) {
    const [b] = await withTenant(r.ctx.tenantId, (tx) =>
      tx
        .select({ id: branches.id })
        .from(branches)
        .where(
          and(
            eq(branches.tenantId, r.ctx.tenantId),
            eq(branches.id, parsed.data.branchId!),
          ),
        )
        .limit(1),
    );
    if (!b) {
      return NextResponse.json({ error: "INVALID_BRANCH" }, { status: 400 });
    }
  }

  try {
    // Revokes the member's sessions itself when a permission is removed
    // (SEC-14), otherwise busts the cached context.
    await updateMemberPermissions(r.ctx.tenantId, userId, parsed.data);
    if (parsed.data.branchId !== undefined) {
      await bustBranchAllowListCache(r.ctx.tenantId, userId);
    }
    logActivity({
      tenantId: r.ctx.tenantId,
      actorUserId: r.ctx.userId,
      action: "team.update",
      category: "team",
      entityType: "user",
      entityId: userId,
      entityLabel: parsed.data.displayName ?? null,
      metadata: { changed: Object.keys(parsed.data) },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof TeamConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    throw err;
  }
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  const r = await requirePermission("manage_team");
  if (!r.ok) return r.response;
  const { userId } = await params;
  // Malformed id → 404 like an unknown one (a uuid cast error was a 500).
  if (!isUuidParam(userId)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const target = await getManagedMember(r.ctx.tenantId, userId);
  if (target && !canManageMember({ ...r.ctx }, target)) {
    return NextResponse.json({ error: "CANNOT_MANAGE_MEMBER" }, { status: 403 });
  }
  try {
    // Revokes every session of the removed account itself (SEC-14).
    await removeTeamMember(r.ctx.tenantId, userId);
    logActivity({
      tenantId: r.ctx.tenantId,
      actorUserId: r.ctx.userId,
      action: "team.delete",
      category: "team",
      entityType: "user",
      entityId: userId,
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof TeamConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    throw err;
  }
}
