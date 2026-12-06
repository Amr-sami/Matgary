import { publicErrorMessage } from "@/lib/api/safe-error";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  requireTenant,
  requireTenantWithBranch,
} from "@/lib/api/auth-helpers";
import { requirePermissionWithBranch } from "@/lib/api/auth-helpers";
import { resolveBranchFilter } from "@/lib/api/branch-context";
import { CATALOG_CACHE, cacheHeaders } from "@/lib/api/cache-headers";
import { listCategories } from "@/lib/repo/catalog";
import { addCategory } from "@/lib/repo/catalog-admin";
import { validationErrorResponse } from "@/lib/api/validation";
import { zInt, zText } from "@/lib/validation/schemas";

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
  const data = await listCategories(r.ctx.tenantId, filter.branchId);
  return NextResponse.json(
    { data, branchId: filter.branchId },
    { headers: cacheHeaders(CATALOG_CACHE) },
  );
}

const createSchema = z.object({
  key: z
    .string()
    .min(1)
    .max(40)
    .regex(/^[a-z0-9_-]+$/, "key must be lowercase letters, digits, _ or -"),
  label: zText(80, 1),
  icon: zText(40).optional(),
  position: zInt().optional(),
  hasAttributes: z.boolean().optional(),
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
    const result = await addCategory(r.ctx.tenantId, r.ctx.branchId, parsed.data);
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error && err.message.includes("duplicate")
            ? "هذا المفتاح مستخدم بالفعل"
            : publicErrorMessage(err, "خطأ", "categories.create.failed"),
      },
      { status: 409 },
    );
  }
}
