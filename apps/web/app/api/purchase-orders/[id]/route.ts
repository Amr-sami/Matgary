import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/api/auth-helpers";
import {
  deletePurchaseOrder,
  getPurchaseOrder,
  PurchaseOrderConflictError,
  updatePurchaseOrderNotes,
} from "@/lib/repo/purchase-orders";
import { redactPurchaseOrderItems } from "@/lib/finance/visibility";
import { validationErrorResponse } from "@/lib/api/validation";
import { zText } from "@/lib/validation/schemas";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const r = await requirePermission("view_purchases");
  if (!r.ok) return r.response;
  const { id } = await params;
  const data = await getPurchaseOrder(r.ctx.tenantId, id);
  if (!data) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // SEC-09: line unit costs need view_cost or manage_purchases.
  return NextResponse.json({ data: redactPurchaseOrderItems(data, r.ctx) });
}

const patchSchema = z.object({
  notes: zText(2000).nullable().optional(),
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const r = await requirePermission("manage_purchases");
  if (!r.ok) return r.response;
  const { id } = await params;
  const body = await req.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  if (parsed.data.notes !== undefined) {
    await updatePurchaseOrderNotes(r.ctx.tenantId, id, parsed.data.notes);
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const r = await requirePermission("manage_purchases");
  if (!r.ok) return r.response;
  const { id } = await params;
  try {
    await deletePurchaseOrder(r.ctx.tenantId, id);
  } catch (err) {
    if (err instanceof PurchaseOrderConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    throw err;
  }
  return NextResponse.json({ ok: true });
}
