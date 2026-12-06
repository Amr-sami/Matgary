// GET  /api/financials/categories — the category tree (system + tenant custom).
// POST /api/financials/categories — create a tenant-custom subcategory under a
//   group. The slug is derived server-side from nameEn (a client-sent `slug`
//   is accepted and ignored, for parity with the mobile client).

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/api/auth-helpers";
import { listCategoriesTree } from "@/lib/finance/categories";
import { auditFinancial } from "@/lib/finance/audit";
import {
  CategoryParentInvalidError,
  CategorySlugConflictError,
  createCustomCategory,
} from "@/lib/finance/category-mutations";
import { validationErrorResponse } from "@/lib/api/validation";
import { zText } from "@/lib/validation/schemas";

const createSchema = z.object({
  parentId: z.string().uuid(),
  nameEn: zText(80, 1),
  nameAr: zText(80, 1),
  slug: z.string().max(80).optional(), // ignored; bounded only
});

export async function GET(_req: NextRequest) {
  // Enforced — new permission key, no audit ramp.
  const r = await requirePermission("view_financials");
  if (!r.ok) return r.response;

  const tree = await listCategoriesTree(r.ctx.tenantId);
  return NextResponse.json({ data: tree });
}

export async function POST(req: NextRequest) {
  const auth = await requirePermission("manage_expense_categories");
  if (!auth.ok) return auth.response;

  const body = await req.json().catch(() => null);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }

  try {
    const created = await createCustomCategory(auth.ctx.tenantId, {
      parentId: parsed.data.parentId,
      nameEn: parsed.data.nameEn,
      nameAr: parsed.data.nameAr,
      createdByUserId: auth.ctx.userId,
    });
    await auditFinancial({
      tenantId: auth.ctx.tenantId,
      actorUserId: auth.ctx.userId,
      action: "finance.category.create",
      entityType: "financial_category",
      entityId: created.id,
      metadata: { parentId: parsed.data.parentId },
    });
    return NextResponse.json({ id: created.id }, { status: 201 });
  } catch (err) {
    if (err instanceof CategoryParentInvalidError)
      return NextResponse.json({ error: "PARENT_INVALID" }, { status: 400 });
    if (err instanceof CategorySlugConflictError)
      return NextResponse.json({ error: "SLUG_CONFLICT" }, { status: 409 });
    throw err;
  }
}
