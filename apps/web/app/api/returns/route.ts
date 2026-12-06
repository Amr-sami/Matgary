import { publicErrorMessage } from "@/lib/api/safe-error";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermissionAudited } from "@/lib/api/auth-helpers";
import { resolveBranchFilter } from "@/lib/api/branch-context";
import { resolveRange, resolveSinceWindow } from "@/lib/api/list-window";
import { listReturns, listSaleRefs, recordReturn } from "@/lib/repo/operations";
import { fanoutEvent } from "@/lib/notifications/dispatch";
import { domainErrorBody, isDomainError } from "@/lib/errors";
import { validationErrorResponse } from "@/lib/api/validation";
import { zInt, zText } from "@/lib/validation/schemas";

export async function GET(req: NextRequest) {
  // `view_returns` — both clients hide the screen without it; the API said
  // 200 with real rows to any member (doc 14 §3.1 C5). Audited, like the
  // POST below, until PERMISSION_ENFORCE_WRITES=1.
  const r = await requirePermissionAudited("view_returns");
  if (!r.ok) return r.response;
  const filter = await resolveBranchFilter(
    r.ctx,
    req.nextUrl.searchParams.get("branchId"),
  );
  if (!filter.ok) {
    return NextResponse.json({ error: filter.error }, { status: filter.status });
  }
  // Default: last 60 days. ?all=1 for full history.
  const range = resolveRange(req);
  const data = range
    ? await listReturns(r.ctx.tenantId, filter.branchId, range.since, range.until)
    : await listReturns(r.ctx.tenantId, filter.branchId, resolveSinceWindow(req, { defaultDays: 60 }));
  // ?withSale=1 (mobile returns screen, audit 2026-12 follow-up M2): attach
  // the parent line's invoice number and unit price, so the list no longer
  // needs a separate /api/sales download just to label and price its rows.
  // Opt-in: the default response is unchanged.
  if (req.nextUrl.searchParams.get("withSale") === "1") {
    const refs = await listSaleRefs(r.ctx.tenantId, data.map((x) => x.saleId));
    return NextResponse.json({
      data: data.map((x) => ({ ...x, sale: refs.get(x.saleId) ?? null })),
      branchId: filter.branchId,
    });
  }
  return NextResponse.json({ data, branchId: filter.branchId });
}

const schema = z.object({
  saleId: z.string().uuid(),
  productId: z.string().uuid(),
  returnedQuantity: zInt({ min: 1 }),
  reason: zText(500),
});

export async function POST(req: NextRequest) {
  const r = await requirePermissionAudited("manage_returns");
  if (!r.ok) return r.response;
  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  try {
    const result = await recordReturn(r.ctx.tenantId, parsed.data);
    void fanoutEvent(r.ctx.tenantId, null, "return.recorded", {
      returnId: result.returnId,
      invoiceId: null, // cheap path — detail screen shows the invoice
      amountEgp: null,
      actorUserId: r.ctx.userId,
      link: `/returns`,
    });
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    // Typed refusals (RETURN_EXCEEDS_SOLD, RETURN_PRODUCT_MISMATCH) keep
    // their code and detail, as on /api/returns/batch.
    if (isDomainError(err)) {
      return NextResponse.json(domainErrorBody(err), { status: err.httpStatus });
    }
    return NextResponse.json(
      { error: publicErrorMessage(err, "خطأ", "returns.record.failed") },
      { status: 400 },
    );
  }
}
