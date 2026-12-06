import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/api/auth-helpers";
import {
  resolveActiveBranch,
  resolveBranchFilter,
} from "@/lib/api/branch-context";
import { CATALOG_CACHE, cacheHeaders } from "@/lib/api/cache-headers";
import { addSupplier, listSuppliers } from "@/lib/repo/suppliers";
import { logActivity } from "@/lib/repo/activity";
import { validationErrorResponse } from "@/lib/api/validation";
import { zText } from "@/lib/validation/schemas";

export async function GET(req: NextRequest) {
  const r = await requirePermission("view_suppliers");
  if (!r.ok) return r.response;
  const filter = await resolveBranchFilter(
    r.ctx,
    req.nextUrl.searchParams.get("branchId"),
  );
  if (!filter.ok) {
    return NextResponse.json({ error: filter.error }, { status: filter.status });
  }
  const data = await listSuppliers(r.ctx.tenantId, filter.branchId);
  return NextResponse.json(
    { data, branchId: filter.branchId },
    { headers: cacheHeaders(CATALOG_CACHE) },
  );
}

const createSchema = z.object({
  name: zText(120, 1),
  phone: zText(40).nullable().optional(),
  email: z.string().trim().email().max(120).nullable().optional().or(z.literal("")),
  address: zText(255).nullable().optional(),
  notes: zText(2000).nullable().optional(),
});

export async function POST(req: NextRequest) {
  const r = await requirePermission("manage_suppliers");
  if (!r.ok) return r.response;
  const branch = await resolveActiveBranch(r.ctx);
  if (!branch) {
    return NextResponse.json(
      { error: "NO_BRANCH_ACCESS" },
      { status: 403 },
    );
  }
  const body = await req.json().catch(() => null);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  const result = await addSupplier(r.ctx.tenantId, branch.branchId, {
    name: parsed.data.name,
    phone: parsed.data.phone || null,
    email: parsed.data.email || null,
    address: parsed.data.address || null,
    notes: parsed.data.notes || null,
  });
  logActivity({
    tenantId: r.ctx.tenantId,
    actorUserId: r.ctx.userId,
    action: "supplier.create",
    category: "supplier",
    entityType: "supplier",
    entityId: (result as { id?: string }).id ?? null,
    entityLabel: parsed.data.name,
    branchId: branch.branchId,
  });
  return NextResponse.json(result, { status: 201 });
}
