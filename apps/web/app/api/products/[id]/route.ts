import { domainErrorBody, isDomainError } from "@/lib/errors";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermissionAudited } from "@/lib/api/auth-helpers";
import { deleteProduct, updateProduct } from "@/lib/repo/catalog";
import { logActivity } from "@/lib/repo/activity";
import { seesCost } from "@/lib/finance/visibility";
import { validationErrorResponse } from "@/lib/api/validation";
import { zInt, zMoney, zText } from "@/lib/validation/schemas";
import { fieldErrorResponse } from "@/lib/api/validation-response";

const patchSchema = z.object({
  name: zText(200, 1).optional(),
  brand: zText(80).nullable().optional(),
  quantity: zInt().optional(),
  price: zMoney().optional(),
  costPrice: zMoney().nullable().optional(),
  lowStockThreshold: zInt().optional(),
  sku: zText(80).nullable().optional(),
  tags: z.array(zText(40)).optional(),
  supplier: zText(120).nullable().optional(),
  supplierId: z.string().uuid().nullable().optional(),
  location: zText(120).nullable().optional(),
  categoryId: z.string().uuid().optional(),
  /** Relative URL minted by POST /api/uploads/product-image; null clears. */
  imageUrl: zText(500).regex(/^\/api\/uploads\/product-image\/[A-Za-z0-9\-]+\/products\/[A-Za-z0-9\-]+\.(jpg|png|webp)$/).nullable().optional(),
});

// C20 — a non-uuid id made Postgres refuse the `id = $2` cast → 500, and an
// unknown uuid was a silent `200 {ok:true}` (plus a phantom product.update /
// product.delete activity row). The uuid gate answers the first without a
// query; updateProduct / deleteProduct already select the row they touch and
// report whether it existed, so the second is a 404 with no extra lookup.
const idSchema = z.string().uuid();
const notFound = () => NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // Same gate as POST /api/products (manage_inventory), audit-mode until
  // PERMISSION_ENFORCE_WRITES=1. The route has no branch context, so use the
  // branch-less audited helper.
  const r = await requirePermissionAudited("manage_inventory");
  if (!r.ok) return r.response;
  const { id } = await params;
  if (!idSchema.safeParse(id).success) return notFound();
  const body = await req.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  if (
    parsed.data.imageUrl &&
    !parsed.data.imageUrl.startsWith(`/api/uploads/product-image/${r.ctx.tenantId}/products/`)
  ) {
    // Shape is checked by zod; the tenant segment must be the caller's own.
    return fieldErrorResponse([{ path: "imageUrl", code: "INVALID_VALUE" }], req);
  }
  // SEC-09: cost is view_cost-only. A caller without it never received
  // costPrice, so whatever it sends (a stale value, or null from an absent
  // form field) is dropped — the stored cost is kept, never wiped.
  const patch = { ...parsed.data };
  if (!seesCost(r.ctx)) delete patch.costPrice;
  try {
    // M-2: old → new price lands in product_price_changes + the activity log.
    if (!(await updateProduct(r.ctx.tenantId, id, patch, { actorUserId: r.ctx.userId, source: "product_patch" }))) {
      return notFound();
    }
  } catch (err) {
    // SEC-28: a foreign categoryId / supplierId → 400.
    if (isDomainError(err)) return NextResponse.json(domainErrorBody(err), { status: err.httpStatus });
    throw err;
  }
  logActivity({
    tenantId: r.ctx.tenantId,
    actorUserId: r.ctx.userId,
    action: "product.update",
    category: "product",
    entityType: "product",
    entityId: id,
    entityLabel: parsed.data.name ?? null,
    metadata: { changed: Object.keys(patch) },
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // Same gate as PATCH above and POST /api/products (doc 14 §3.1 C5).
  const r = await requirePermissionAudited("manage_inventory");
  if (!r.ok) return r.response;
  const { id } = await params;
  if (!idSchema.safeParse(id).success) return notFound();
  if (!(await deleteProduct(r.ctx.tenantId, id))) return notFound();
  logActivity({
    tenantId: r.ctx.tenantId,
    actorUserId: r.ctx.userId,
    action: "product.delete",
    category: "product",
    entityType: "product",
    entityId: id,
  });
  return NextResponse.json({ ok: true });
}
