import { internalErrorResponse } from "@/lib/api/safe-error";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  requireTenant,
  requireTenantWithBranch,
} from "@/lib/api/auth-helpers";
import { requirePermissionWithBranch } from "@/lib/api/auth-helpers";
import { resolveBranchFilter } from "@/lib/api/branch-context";
import { resolveRange, resolveSinceWindow } from "@/lib/api/list-window";
import { listRecentlySoldProductIds, listSales, listSalesPage, recordSale } from "@/lib/repo/operations";
import { parseAlertOrigin } from "@/lib/notifications/sale-alerts";
import { logActivity } from "@/lib/repo/activity";
import { normalizeEgyptPhone } from "@/lib/validators/egypt";
import { isDomainError, domainErrorBody } from "@/lib/errors";
import { checkTenantRateLimit } from "@/lib/api/tenant-rate-limit";
import { seesCost, stripCost } from "@/lib/finance/visibility";
import { saleAuthorityFor } from "@/lib/sales/exceptions";
import { validationErrorResponse } from "@/lib/api/validation";
import { zInt, zMoney, zText } from "@/lib/validation/schemas";
import { capPercentDiscount } from "@/lib/validation/request-rules";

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
  // Cursor mode: opt-in via `?paginated=1`. Returns { data, nextCursor }.
  // Default (no param) keeps the legacy unpaginated shape so existing
  // clients work unchanged. New UIs should call with paginated=1.
  if (req.nextUrl.searchParams.get("paginated") === "1") {
    const cursor = req.nextUrl.searchParams.get("cursor");
    const limitRaw = req.nextUrl.searchParams.get("limit");
    const limit = limitRaw ? Math.min(200, Math.max(1, Number(limitRaw))) : 50;
    // Digital collections (05 §4.13): pending | confirmed | rejected | any.
    const statusRaw = req.nextUrl.searchParams.get("collectionStatus");
    if (statusRaw && !(COLLECTION_STATUS_FILTERS as readonly string[]).includes(statusRaw)) {
      return NextResponse.json(
        { error: "INVALID_REQUEST", detail: { path: "collectionStatus", message: "invalid value" } },
        { status: 400 },
      );
    }
    const page = await listSalesPage(r.ctx.tenantId, {
      branchId: filter.branchId,
      cursor,
      limit,
      collectionStatus: (statusRaw as CollectionStatusFilter | null) ?? null,
    });
    return NextResponse.json({
      // SEC-09: costPriceAtSale only for view_cost holders.
      data: seesCost(r.ctx) ? page.data : stripCost(page.data),
      nextCursor: page.nextCursor,
      branchId: filter.branchId,
    });
  }
  // Default: last 60 days. Covers every dashboard widget + the
  // inventory dead-stock window (60 days). Callers that need true full
  // history (reports, audits) opt in via `?all=1`.
  // Mobile POS "recent products" strip (audit 2026-12, M1): the newest
  // distinct products sold, same scope and window as the list below.
  const recentRaw = req.nextUrl.searchParams.get("recentProducts");
  if (recentRaw) {
    const limit = Math.min(100, Math.max(1, Number(recentRaw) || 50));
    const data = await listRecentlySoldProductIds(
      r.ctx.tenantId,
      filter.branchId,
      resolveSinceWindow(req, { defaultDays: 60 }),
      limit,
    );
    return NextResponse.json({ data, branchId: filter.branchId });
  }
  const range = resolveRange(req);
  const rows = range
    ? await listSales(r.ctx.tenantId, filter.branchId, range.since, range.until)
    : await listSales(r.ctx.tenantId, filter.branchId, resolveSinceWindow(req, { defaultDays: 60 }));
  // SEC-09: costPriceAtSale only for view_cost holders.
  const data = seesCost(r.ctx) ? rows : stripCost(rows);
  return NextResponse.json({ data, branchId: filter.branchId });
}

const recordSchema = z.object({
  productId: z.string().uuid(),
  quantitySold: zInt({ min: 1 }),
  // Catalogue price unless override_price (SEC-06, enforced in recordSale).
  pricePerUnit: zMoney({ max: 10_000_000 }),
  note: zText(500).optional(),
  discountType: z.enum(["percentage", "fixed"]).optional(),
  discountValue: zMoney().optional(),
  customDate: z.string().datetime().optional(),
  invoiceId: zText(40).optional(),
  customerName: zText(120).optional(),
  customerPhone: zText(40).optional(),
  paymentMethod: z.enum(["cash", "instapay", "wallet", "card", "deferred"]).optional(),
  // Digital collections (05 §4.7): one accumulating part per invoice, no splits.
  collectionAccountId: z.string().uuid().optional(),
  payerPhoneLast4: z.string().regex(/^\d{4}$/).optional(),
  payerReference: z.string().regex(/^[0-9A-Za-z]{4,16}$/).optional(),
  overrideReason: zText(500).optional(),
}).superRefine(capPercentDiscount("discountType", "discountValue"));

const COLLECTION_STATUS_FILTERS = ["pending", "confirmed", "rejected", "any"] as const;
type CollectionStatusFilter = (typeof COLLECTION_STATUS_FILTERS)[number];

export async function POST(req: NextRequest) {
  const r = await requirePermissionWithBranch("record_sales");
  if (!r.ok) return r.response;
  const rl = await checkTenantRateLimit(r.ctx.tenantId, "write.default");
  if (!rl.ok) return rl.response;
  const body = await req.json().catch(() => null);
  const parsed = recordSchema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  // Customer phone normalises to canonical +20 form, exactly as
  // /api/sales/cart does, so every reader keyed on customer_phone (the
  // customer ledger, the v1 customers aggregation, /api/sales/settle) sees
  // one row per person regardless of which endpoint wrote the sale. Junk
  // input becomes null rather than rejecting the sale.
  const normalisedCustomerPhone = parsed.data.customerPhone
    ? normalizeEgyptPhone(parsed.data.customerPhone) ?? null
    : null;
  const { overrideReason, ...saleInput } = parsed.data;
  try {
    const result = await recordSale(r.ctx.tenantId, {
      ...saleInput,
      customerPhone: normalisedCustomerPhone ?? undefined,
      customDate: parsed.data.customDate ? new Date(parsed.data.customDate) : undefined,
      recordedByUserId: r.ctx.userId,
      branchId: r.ctx.branchId,
      // Sale alerts (doc 16 §2): the recording device stays silent.
      alertOrigin: parseAlertOrigin(req.headers.get("X-Alert-Origin")),
      outboxReplay: req.headers.get("X-Outbox-Replay") === "1",
      authority: saleAuthorityFor(r.ctx),
      exceptionReason: overrideReason,
    });
    logActivity({
      tenantId: r.ctx.tenantId,
      actorUserId: r.ctx.userId,
      action: "sale.create",
      category: "sale",
      entityType: "sale",
      entityId: result.saleId,
      branchId: r.ctx.branchId,
      metadata: {
        productId: parsed.data.productId,
        quantitySold: parsed.data.quantitySold,
        pricePerUnit: parsed.data.pricePerUnit,
        paymentMethod: parsed.data.paymentMethod ?? null,
        ...(result.collectionIds?.length ? { collectionIds: result.collectionIds } : {}),
      },
    });
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (isDomainError(err)) {
      return NextResponse.json(domainErrorBody(err), { status: err.httpStatus });
    }
    // SEC-24: no driver text (SQL + bound customer values) to clients.
    return internalErrorResponse(err, "sales.create.failed");
  }
}
