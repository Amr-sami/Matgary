import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermissionWithBranch } from "@/lib/api/auth-helpers";
import { bulkDeleteProducts, bulkUpdateProducts } from "@/lib/repo/catalog";
import { seesCost } from "@/lib/finance/visibility";
import { validationErrorResponse } from "@/lib/api/validation";
import { zInt, zMoney, zText } from "@/lib/validation/schemas";

const patchSchema = z.object({
  ids: z.array(z.string().uuid()).min(1),
  patch: z
    .object({
      brand: zText(80).nullable().optional(),
      quantity: zInt().optional(),
      price: zMoney().optional(),
      costPrice: zMoney().nullable().optional(),
      lowStockThreshold: zInt().optional(),
      tags: z.array(zText(40)).optional(),
      supplier: zText(120).nullable().optional(),
      location: zText(120).nullable().optional(),
    })
    .refine((v) => Object.keys(v).length > 0, "patch must include at least one field"),
});

export async function PATCH(req: NextRequest) {
  // Same gate as POST /api/products and PATCH /api/products/[id]
  // (manage_inventory), audit mode until PERMISSION_ENFORCE_WRITES=1
  // (doc 14 §3.1 C5).
  const r = await requirePermissionWithBranch("manage_inventory");
  if (!r.ok) return r.response;
  const body = await req.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  // SEC-09: a caller without view_cost cannot write cost in bulk (it would
  // overwrite cost it may not read); the key is refused outright.
  if (parsed.data.patch.costPrice !== undefined && !seesCost(r.ctx)) {
    return NextResponse.json({ error: "COST_FORBIDDEN" }, { status: 403 });
  }
  await bulkUpdateProducts(r.ctx.tenantId, parsed.data.ids, parsed.data.patch, {
    actorUserId: r.ctx.userId,
    source: "product_bulk",
  });
  return NextResponse.json({ ok: true });
}

const deleteSchema = z.object({ ids: z.array(z.string().uuid()).min(1) });

export async function DELETE(req: NextRequest) {
  // Same gate as DELETE /api/products/[id] (doc 14 §3.1 C5).
  const r = await requirePermissionWithBranch("manage_inventory");
  if (!r.ok) return r.response;
  const body = await req.json().catch(() => null);
  const parsed = deleteSchema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  await bulkDeleteProducts(r.ctx.tenantId, parsed.data.ids);
  return NextResponse.json({ ok: true });
}
