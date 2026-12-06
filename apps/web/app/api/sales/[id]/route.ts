import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermissionAudited, requireTenant } from "@/lib/api/auth-helpers";
import { getSaleById, updateSale, voidSale } from "@/lib/repo/operations";
import { seesCost, stripCost } from "@/lib/finance/visibility";
import { domainErrorBody, isDomainError } from "@/lib/errors";
import { saleAuthorityFor } from "@/lib/sales/exceptions";
import { validationErrorResponse } from "@/lib/api/validation";
import { zInt, zMoney, zText } from "@/lib/validation/schemas";
import { PERCENT_DISCOUNT_MAX } from "@/lib/validation/request-rules";
import { fieldErrorResponse } from "@/lib/api/validation-response";

// C20 — an id that cannot exist (not a uuid) and one that does not exist both
// answer 404 NOT_FOUND. Without the uuid gate Postgres refuses the `id = $2`
// cast and the route 500s (PATCH even echoed the failed SQL back as a 400);
// without the lookup, updateSale/voidSale throw a plain Error for a missing
// row, which surfaced as 400/500.
const idSchema = z.string().uuid();
const notFound = () => NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const r = await requireTenant();
  if (!r.ok) return r.response;
  const { id } = await params;
  if (!idSchema.safeParse(id).success) return notFound();
  const sale = await getSaleById(r.ctx.tenantId, id);
  if (!sale) return notFound();
  // SEC-09: costPriceAtSale only for view_cost holders.
  return NextResponse.json({ data: seesCost(r.ctx) ? sale : stripCost(sale) });
}

const patchSchema = z.object({
  quantitySold: zInt({ min: 1 }).optional(),
  pricePerUnit: zMoney().optional(),
  discountType: z.enum(["percentage", "fixed"]).nullable().optional(),
  discountValue: zMoney().nullable().optional(),
  note: zText(500).nullable().optional(),
  saleDate: z.string().datetime().optional(),
  // SEC-06: justification stored with any exception this edit uses.
  overrideReason: zText(500).optional(),
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // Editing / voiding an existing sale is `modify_sales` (doc 14 §3.1 C5),
  // the permission the web sales page checks before showing these actions.
  const r = await requirePermissionAudited("modify_sales");
  if (!r.ok) return r.response;
  const { id } = await params;
  if (!idSchema.safeParse(id).success) return notFound();
  const body = await req.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  const current = await getSaleById(r.ctx.tenantId, id);
  if (!current) return notFound();
  // Percentage discounts are 0–100 (the maths used to cap them silently). The
  // edit may change the type, the value or both; the stored half fills in the
  // other. An edit that touches neither is not re-checked.
  if (parsed.data.discountType !== undefined || parsed.data.discountValue !== undefined) {
    const type = parsed.data.discountType === undefined ? current.discountType : parsed.data.discountType;
    const value = parsed.data.discountValue === undefined ? current.discountValue : parsed.data.discountValue;
    if (type === "percentage" && typeof value === "number" && value > PERCENT_DISCOUNT_MAX) {
      return fieldErrorResponse([{ path: "discountValue", code: "TOO_LARGE", max: PERCENT_DISCOUNT_MAX }], req);
    }
  }
  // "Sale missing" is pre-empted above. The only other refusals are the typed
  // SEC-06 ones (PRICE_OVERRIDE_FORBIDDEN, BACKDATE_FORBIDDEN,
  // SALE_DATE_IN_FUTURE, INSUFFICIENT_STOCK); a DB failure stays a real 500
  // — the old catch-all turned it into a 400 carrying the raw query text.
  const { overrideReason, ...patch } = parsed.data;
  try {
    await updateSale(
      r.ctx.tenantId,
      id,
      {
        ...patch,
        saleDate: patch.saleDate ? new Date(patch.saleDate) : undefined,
      },
      {
        actorUserId: r.ctx.userId,
        authority: saleAuthorityFor(r.ctx),
        exceptionReason: overrideReason ?? null,
      },
    );
  } catch (err) {
    if (isDomainError(err)) {
      return NextResponse.json(domainErrorBody(err), { status: err.httpStatus });
    }
    throw err;
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const r = await requirePermissionAudited("modify_sales");
  if (!r.ok) return r.response;
  const { id } = await params;
  if (!idSchema.safeParse(id).success) return notFound();
  if (!(await getSaleById(r.ctx.tenantId, id))) return notFound();
  await voidSale(r.ctx.tenantId, id);
  return NextResponse.json({ ok: true });
}
