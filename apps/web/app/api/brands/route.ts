import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { domainErrorBody, isDomainError } from "@/lib/errors";
import {
  requireTenant,
  requireTenantWithBranch,
} from "@/lib/api/auth-helpers";
import { requirePermissionWithBranch } from "@/lib/api/auth-helpers";
import { resolveBranchFilter } from "@/lib/api/branch-context";
import { CATALOG_CACHE, cacheHeaders } from "@/lib/api/cache-headers";
import { listBrands } from "@/lib/repo/catalog";
import { addBrand } from "@/lib/repo/catalog-admin";
import { validationErrorResponse } from "@/lib/api/validation";
import { zText } from "@/lib/validation/schemas";

export async function GET(req: NextRequest) {
  const r = await requireTenant();
  if (!r.ok) return r.response;
  const filter = await resolveBranchFilter(
    r.ctx,
    req.nextUrl.searchParams.get("branchId"),
  );
  if (!filter.ok) {
    return NextResponse.json({ error: filter.error }, { status: filter.status });
  }
  const categoryId = req.nextUrl.searchParams.get("categoryId") || undefined;
  const data = await listBrands(r.ctx.tenantId, filter.branchId, categoryId);
  return NextResponse.json(
    { data, branchId: filter.branchId },
    { headers: cacheHeaders(CATALOG_CACHE) },
  );
}

const createSchema = z.object({
  name: zText(80, 1),
  categoryId: z.string().uuid().nullable().optional(),
});

export async function POST(req: NextRequest) {
  const r = await requirePermissionWithBranch("manage_catalog");
  if (!r.ok) return r.response;
  const body = await req.json().catch(() => null);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  try {
    const result = await addBrand(r.ctx.tenantId, r.ctx.branchId, {
      name: parsed.data.name,
      categoryId: parsed.data.categoryId ?? null,
    });
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    // L-C2: a foreign / unknown categoryId → 400.
    if (isDomainError(err)) return NextResponse.json(domainErrorBody(err), { status: err.httpStatus });
    throw err;
  }
}
