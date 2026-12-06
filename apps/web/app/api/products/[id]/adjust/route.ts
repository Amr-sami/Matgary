import { publicErrorMessage } from "@/lib/api/safe-error";
import { NextRequest, NextResponse } from "next/server";
import { fieldErrorResponse } from "@/lib/api/validation-response";
import { z } from "zod";
import { requirePermissionWithBranch } from "@/lib/api/auth-helpers";
import { adjustProductQuantity } from "@/lib/repo/catalog";
import { logActivity } from "@/lib/repo/activity";
import { fanoutEvent } from "@/lib/notifications/dispatch";
import { withTenant } from "@/lib/db";
import { products as productsTable } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { validationErrorResponse } from "@/lib/api/validation";
import { INT4_MAX, zInt } from "@/lib/validation/schemas";

// Signed whole number. Bounded to the int4 range so an oversized delta is a
// 400, not a Postgres overflow. Whether a manual adjust may take stock below
// 0 is an undefined business rule (inventory rule 9): unchanged here.
const schema = z.object({ delta: zInt({ allowNegative: true, min: -INT4_MAX, max: INT4_MAX }) });

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // Stock adjustments are inherently per-branch — every "+1 / -1" lands at
  // the active branch only. Use the active context. Same gate as POST
  // /api/products: manage_inventory, audit-mode until
  // PERMISSION_ENFORCE_WRITES=1.
  const r = await requirePermissionWithBranch("manage_inventory");
  if (!r.ok) return r.response;
  const { id } = await params;
  // C20 class (second-review PoC): a non-uuid id made Postgres refuse the
  // cast → 500. A malformed id is a 400 under the shared contract.
  if (!z.string().uuid().safeParse(id).success) {
    return fieldErrorResponse([{ path: "id", code: "INVALID_VALUE" }], req);
  }
  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  try {
    // Multi-store: products belong to a single branch and carry their qty
    // directly. The repo verifies the product matches the active branch.
    const newQuantity = await adjustProductQuantity(
      r.ctx.tenantId,
      id,
      parsed.data.delta,
    );
    logActivity({
      tenantId: r.ctx.tenantId,
      actorUserId: r.ctx.userId,
      action: "product.adjust",
      category: "product",
      entityType: "product",
      entityId: id,
      branchId: r.ctx.branchId,
      metadata: { delta: parsed.data.delta, newQuantity },
    });
    // One cheap read to resolve the product name for the push body.
    const [p] = await withTenant(r.ctx.tenantId, (tx) =>
      tx
        .select({ name: productsTable.name })
        .from(productsTable)
        .where(and(eq(productsTable.tenantId, r.ctx.tenantId), eq(productsTable.id, id)))
        .limit(1),
    );
    void fanoutEvent(r.ctx.tenantId, r.ctx.branchId, "inventory.adjusted", {
      productId: id,
      productName: p?.name ?? "?",
      deltaQty: parsed.data.delta,
      newQty: newQuantity,
      actorUserId: r.ctx.userId,
      link: `/inventory/${id}`,
    });
    return NextResponse.json({ newQuantity });
  } catch (err) {
    return NextResponse.json(
      { error: publicErrorMessage(err, "خطأ", "products.adjust.failed") },
      { status: 404 },
    );
  }
}
