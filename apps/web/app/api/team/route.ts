import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { requirePermission } from "@/lib/api/auth-helpers";
import { resolveBranchFilter } from "@/lib/api/branch-context";
import {
  addTeamMember,
  canGrantPermissions,
  listTeamMembers,
  TeamConflictError,
} from "@/lib/repo/team";
import { ALL_PERMISSIONS, type Permission } from "@/lib/permissions";
import { logActivity } from "@/lib/repo/activity";
import { withTenant } from "@/lib/db";
import { branches } from "@/lib/db/schema";
import { validationErrorResponse } from "@/lib/api/validation";
import { zText } from "@/lib/validation/schemas";

export async function GET(req: NextRequest) {
  const r = await requirePermission("manage_team");
  if (!r.ok) return r.response;
  const filter = await resolveBranchFilter(
    r.ctx,
    req.nextUrl.searchParams.get("branchId"),
  );
  if (!filter.ok) {
    return NextResponse.json({ error: filter.error }, { status: filter.status });
  }
  const data = await listTeamMembers(r.ctx.tenantId, filter.branchId);
  return NextResponse.json({ data, branchId: filter.branchId });
}

const createSchema = z.object({
  // Same rule as lib/repo/team.ts (which still re-checks): lower-case
  // [a-z0-9._-], 2–40. Upper case is folded like the repo always did.
  username: zText(40, 2).toLowerCase().regex(/^[a-z0-9._-]{2,40}$/),
  displayName: zText(80, 1),
  password: z.string().min(8).max(128),
  permissions: z
    .array(z.enum(ALL_PERMISSIONS as [Permission, ...Permission[]]))
    .default([]),
  phone: zText(40).nullable().optional(),
  nationalId: zText(40).nullable().optional(),
  address: zText(255).nullable().optional(),
  profilePhotoPath: zText(255).nullable().optional(),
  idPhotoPath: zText(255).nullable().optional(),
  branchId: z.string().uuid(),
});

export async function POST(req: NextRequest) {
  const r = await requirePermission("manage_team");
  if (!r.ok) return r.response;
  const body = await req.json().catch(() => null);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  // SEC-11 — a non-owner manager cannot mint an account more powerful than
  // itself (it would know the password): only permissions it holds, and
  // never manage_team / manage_payroll / owner-granted keys.
  if (!canGrantPermissions({ ...r.ctx }, parsed.data.permissions)) {
    return NextResponse.json({ error: "CANNOT_GRANT_PERMISSIONS" }, { status: 403 });
  }
  // Multi-store: each staff member is locked to one branch. Validate the
  // branch exists in this tenant before insert — without this an attacker
  // who knows another tenant's branch UUID could attach their staff to it.
  const [branch] = await withTenant(r.ctx.tenantId, (tx) =>
    tx
      .select({ id: branches.id })
      .from(branches)
      .where(
        and(
          eq(branches.tenantId, r.ctx.tenantId),
          eq(branches.id, parsed.data.branchId),
        ),
      )
      .limit(1),
  );
  if (!branch) {
    return NextResponse.json({ error: "INVALID_BRANCH" }, { status: 400 });
  }

  try {
    const result = await addTeamMember(r.ctx.tenantId, parsed.data);
    logActivity({
      tenantId: r.ctx.tenantId,
      actorUserId: r.ctx.userId,
      action: "team.add",
      category: "team",
      entityType: "user",
      entityId: result.userId,
      entityLabel: parsed.data.displayName,
      branchId: parsed.data.branchId,
      metadata: {
        username: parsed.data.username,
        permissions: parsed.data.permissions,
      },
    });
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof TeamConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    throw err;
  }
}
