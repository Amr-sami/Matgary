import { and, eq, desc, gte, lt, sql, inArray } from "drizzle-orm";
import { withTenant } from "@/lib/db";
import {
  branches as branchesTable,
  products,
  productAttributeValues,
  categoryAttributes,
  productHistory,
  sales,
  returns as returnsTable,
  shopSettings,
  salePayments,
  stockDiscrepancies,
} from "@/lib/db/schema";
import type {
  Sale,
  Return,
  DiscountType,
  PaymentMethod,
} from "@/lib/types";
import { calcLineDiscount, calcOrderDiscount } from "@/lib/repo/sale-discounts";
import { bustInsightsCache } from "@/lib/repo/insights";
import { fanoutEvent } from "@/lib/notifications/dispatch";
import { alertSale } from "@/lib/notifications/sale-alerts";
import { DomainError } from "@/lib/errors";
import {
  NO_SALE_AUTHORITY,
  checkSaleDate,
  checkUnitPrice,
  discountException,
  recordSaleExceptions,
  toPiasters,
  type SaleAuthority,
  type SaleExceptionRecord,
} from "@/lib/sales/exceptions";
import { priceChangesBeforeSale } from "@/lib/sales/price-change-audit";
import { withSpan } from "@/lib/observability/tracing";
import {
  applyCredit as walletApplyCredit,
  earnPoints as walletEarnPoints,
  redeemPoints as walletRedeemPoints,
} from "@/lib/repo/loyalty";
import { resolveCollectionsFeatures } from "@/lib/collections/flags";
import type { CollectionPartInput } from "@/lib/collections/math";
import {
  NO_SALE_COLLECTIONS,
  createSaleCollections,
  createSettlementCollection,
  lockCollectionsForSales,
  onSaleLinesDeleted,
  onSaleReturned,
  onSaleUpdated,
  saleCollectionIdsForInvoice,
  type SaleCollectionsResult,
} from "@/lib/repo/collections";
import { flushMatchEffects } from "@/lib/repo/collection-matching";
import { isDigitalMethod } from "@matgary/domain/collections/types";
import { netLineTotal, round2, netTotalSql, hasKeptSql } from "@/lib/repo/sale-net";

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function makeInvoiceId(): string {
  const ts = Date.now().toString(36);
  const rnd = Math.random().toString(36).slice(2, 8);
  return `INV-${ts}${rnd}`.toUpperCase();
}

function num(v: string | null): number | undefined {
  return v == null ? undefined : Number(v);
}

export function rowToSale(r: typeof sales.$inferSelect): Sale {
  const subtotalN = Number(r.subtotal);
  const totalN = Number(r.totalPrice);
  const attrs = (r.attributesSnapshot ?? {}) as Record<string, string>;
  return {
    id: r.id,
    invoiceId: r.invoiceId ?? undefined,
    productId: r.productId,
    productName: r.productName,
    category: r.categoryId,
    gender: attrs.gender ?? "",
    brand: r.brand ?? undefined,
    quantitySold: r.quantitySold,
    pricePerUnit: Number(r.pricePerUnit),
    costPriceAtSale: num(r.costPriceAtSale),
    subtotal: subtotalN,
    discountType: (r.discountType as DiscountType | null) ?? undefined,
    discountValue: num(r.discountValue),
    discountAmount: num(r.discountAmount),
    totalPrice: totalN,
    saleDate: r.saleDate,
    isReturned: r.isReturned,
    returnedAt: r.returnedAt ?? undefined,
    returnedQuantity: r.returnedQuantity ?? undefined,
    note: r.note ?? undefined,
    customerName: r.customerName ?? undefined,
    customerPhone: r.customerPhone ?? undefined,
    paymentMethod: (r.paymentMethod as PaymentMethod | null) ?? undefined,
    isPaid: r.isPaid,
    paidAt: r.paidAt ?? undefined,
    amountPaid: Number(r.amountPaid ?? 0),
    partialPaidAt: r.partialPaidAt ?? undefined,
    // Digital collections (0055): the invoice-level verification status.
    collectionStatus: (r.collectionStatus as Sale["collectionStatus"]) ?? null,
    // Sales channel (migration 0057). Defaults to 'store' for any row
    // whose column is unexpectedly null (shouldn't happen — the migration
    // sets NOT NULL + default 'store' — but belt and braces for pre-0057
    // rows read before the migration applied).
    channel: (r.channel === "online" ? "online" : "store") as "store" | "online",
  };
}

function rowToReturn(r: typeof returnsTable.$inferSelect): Return {
  return {
    id: r.id,
    saleId: r.saleId,
    productId: r.productId,
    productName: r.productName,
    returnedQuantity: r.returnedQuantity,
    returnDate: r.returnDate,
    reason: r.reason ?? "",
  };
}

/**
 * Compute the partial-payment field set for a sale insert.
 *
 * Non-deferred (cash / instapay / card) sales are always fully paid in one
 * shot — amount_paid equals total_price. Deferred sales start at whatever
 * the customer handed over at the counter; if that fully covers the line
 * we treat it as paid. The flags isPaid / paidAt / partialPaidAt are kept
 * consistent so old code that filters on `is_paid` keeps working.
 */
function computePaidFields(
  method: PaymentMethod | "cash",
  totalPrice: number,
  amountPaidNow?: number,
): {
  amountPaid: string;
  isPaid: boolean;
  paidAt: Date | null;
  partialPaidAt: Date | null;
} {
  const now = new Date();
  if (method !== "deferred") {
    return {
      amountPaid: String(totalPrice),
      isPaid: true,
      paidAt: now,
      partialPaidAt: null,
    };
  }
  const paid = Math.max(
    0,
    Math.min(Number(amountPaidNow ?? 0), totalPrice),
  );
  const isFullyPaid = paid >= totalPrice && totalPrice > 0;
  return {
    amountPaid: String(paid),
    isPaid: isFullyPaid,
    paidAt: isFullyPaid ? now : null,
    partialPaidAt: paid > 0 && !isFullyPaid ? now : null,
  };
}

/**
 * Decrement / increment a product's on-hand quantity atomically. `delta` is
 * signed. Returns the new quantity so callers can drop it into product_history.
 *
 * Multi-store: each product belongs to one branch and carries its own qty,
 * so this function no longer takes a branchId — the product row IS the
 * branch context.
 */
async function adjustProductStock(
  tx: Parameters<Parameters<typeof withTenant>[1]>[0],
  tenantId: string,
  productId: string,
  delta: number,
  opts: { allowNegative?: boolean; floorAtZero?: boolean } = {},
): Promise<number> {
  // FOR UPDATE: the new quantity is computed from this read, so the row
  // must stay locked until the transaction commits. Without the lock two
  // concurrent sales both read the same quantity and one decrement is lost
  // (audit 2026-12, B1). Re-locking a row this transaction already holds
  // (the cart path locks its products up front) is a no-op.
  const [row] = await tx
    .select({ quantity: products.quantity, branchId: products.branchId })
    .from(products)
    .where(
      and(eq(products.tenantId, tenantId), eq(products.id, productId)),
    )
    .limit(1)
    .for("update");
  if (!row) {
    // Typed so the legacy single-line POST /api/sales answers 404, not a 500.
    throw new DomainError("PRODUCT_NOT_FOUND", 404, { message: "المنتج غير موجود" });
  }
  // S7 oversell: a sale that physically already happened may take more
  // than the shelf shows — drive the quantity to the floor, never below.
  const next = opts.floorAtZero
    ? Math.max(0, row.quantity + delta)
    : row.quantity + delta;
  if (next < 0 && !opts.allowNegative) {
    // Same code the cart route uses, so every client sees one INSUFFICIENT_STOCK
    // (the plain Error used to surface as 500 INTERNAL on POST /api/sales).
    throw new DomainError("INSUFFICIENT_STOCK", 400, {
      message: "الكمية المطلوبة غير متوفرة في هذا الفرع",
      productId,
      available: row.quantity,
      requested: -delta,
    });
  }
  await tx
    .update(products)
    .set({ quantity: next, updatedAt: new Date() })
    .where(
      and(eq(products.tenantId, tenantId), eq(products.id, productId)),
    );
  return next;
}

/**
 * Snapshot a product's attribute labels at sale time so the receipt + history
 * stay accurate even if the tenant later renames an attribute value.
 */
async function loadAttributeSnapshot(
  tx: Parameters<Parameters<typeof withTenant>[1]>[0],
  tenantId: string,
  productId: string,
): Promise<Record<string, string>> {
  const rows = await tx
    .select({
      key: categoryAttributes.key,
      label: productAttributeValues.valueLabel,
    })
    .from(productAttributeValues)
    .innerJoin(
      categoryAttributes,
      eq(categoryAttributes.id, productAttributeValues.attributeId),
    )
    .where(
      and(
        eq(productAttributeValues.tenantId, tenantId),
        eq(productAttributeValues.productId, productId),
      ),
    );
  const snap: Record<string, string> = {};
  for (const r of rows) snap[r.key] = r.label;
  return snap;
}

/**
 * Bulk version of loadAttributeSnapshot. One query for an array of product
 * ids, returning a Map keyed by product id. Used by recordCartSale to avoid
 * N queries inside the cart pre-loop.
 */
async function loadAttributeSnapshotsBulk(
  tx: Parameters<Parameters<typeof withTenant>[1]>[0],
  tenantId: string,
  productIds: string[],
): Promise<Map<string, Record<string, string>>> {
  const out = new Map<string, Record<string, string>>();
  if (productIds.length === 0) return out;
  const rows = await tx
    .select({
      productId: productAttributeValues.productId,
      key: categoryAttributes.key,
      label: productAttributeValues.valueLabel,
    })
    .from(productAttributeValues)
    .innerJoin(
      categoryAttributes,
      eq(categoryAttributes.id, productAttributeValues.attributeId),
    )
    .where(
      and(
        eq(productAttributeValues.tenantId, tenantId),
        inArray(productAttributeValues.productId, productIds),
      ),
    );
  for (const r of rows) {
    let snap = out.get(r.productId);
    if (!snap) {
      snap = {};
      out.set(r.productId, snap);
    }
    snap[r.key] = r.label;
  }
  // Ensure every requested product has an entry, even if empty — callers can
  // then read without a presence check.
  for (const pid of productIds) {
    if (!out.has(pid)) out.set(pid, {});
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────────────
// Sales — read paths
// ─────────────────────────────────────────────────────────────────────────────

export async function listSales(
  tenantId: string,
  /** When set, restrict to that branch. Null = no filter (every branch). */
  branchId?: string | null,
  /** Optional cutoff. When set, only sales with `saleDate >= since` are
   *  returned. The composite index `sales_tenant_branch_date_idx` keeps
   *  the filter cheap. Callers that need full history pass `undefined`. */
  since?: Date,
  /** Optional inclusive upper bound at ms precision, for a date range. */
  until?: Date,
): Promise<Sale[]> {
  return withTenant(tenantId, async (tx) => {
    const filters = [eq(sales.tenantId, tenantId)];
    if (branchId) filters.push(eq(sales.branchId, branchId));
    if (since) filters.push(gte(sales.saleDate, since));
    // Inclusive at millisecond precision — the client filter compares JS
    // Dates (ms), Postgres keeps µs: `< until + 1 ms` keeps 23:59:59.999xxx.
    if (until) filters.push(lt(sales.saleDate, new Date(until.getTime() + 1)));
    const rows = await tx
      .select()
      .from(sales)
      .where(and(...filters))
      .orderBy(desc(sales.saleDate));
    return rows.map(rowToSale);
  });
}

// Cursor-paginated read. The legacy `listSales` returns every row for the
// branch and is fine for small tenants; at 10K invoices the offset/full
// scan starts to bite. Callers that want predictable latency at scale
// should use this variant.
//
// Cursor format: `<saleDate ISO>:<saleId>` — saleDate is the primary
// sort key, saleId breaks ties so the cursor is unambiguous even when
// two sales land in the same millisecond.

export interface ListSalesPageInput {
  /** When set, restrict to that branch. */
  branchId?: string | null;
  /** Page size. Defaults to 50; capped at 200 by the route. */
  limit?: number;
  /** Opaque cursor from a previous page. Null/missing = first page. */
  cursor?: string | null;
  /** Digital collections: only lines with this `collection_status`
   *  (`any` = IS NOT NULL, i.e. every digital sale with a collection). */
  collectionStatus?: "pending" | "confirmed" | "rejected" | "any" | null;
}

export interface ListSalesPageResult {
  data: Sale[];
  /** Pass back as `cursor` to fetch the next page. Null = last page. */
  nextCursor: string | null;
}

export function encodeSaleCursor(row: { saleDate: Date; id: string }): string {
  return `${row.saleDate.toISOString()}:${row.id}`;
}

export function decodeSaleCursor(
  raw: string | null | undefined,
): { saleDate: Date; id: string } | null {
  if (!raw) return null;
  // The ISO timestamp itself contains ':' (HH:mm:ss), so split on the LAST
  // one — sale ids are uuids and never contain a colon.
  const i = raw.lastIndexOf(":");
  if (i < 0) return null;
  const iso = raw.slice(0, i);
  const id = raw.slice(i + 1);
  const d = new Date(iso);
  if (Number.isNaN(d.getTime()) || !id) return null;
  return { saleDate: d, id };
}

export async function listSalesPage(
  tenantId: string,
  input: ListSalesPageInput = {},
): Promise<ListSalesPageResult> {
  const limit = Math.max(1, Math.min(200, input.limit ?? 50));
  const cursor = decodeSaleCursor(input.cursor ?? null);
  return withTenant(tenantId, async (tx) => {
    // Pull `limit + 1` so we can determine if there's a next page without
    // a separate count query.
    const filters = [eq(sales.tenantId, tenantId)];
    if (input.branchId) filters.push(eq(sales.branchId, input.branchId));
    if (input.collectionStatus === "any") {
      filters.push(sql`${sales.collectionStatus} IS NOT NULL`);
    } else if (input.collectionStatus) {
      filters.push(eq(sales.collectionStatus, input.collectionStatus));
    }
    if (cursor) {
      // (saleDate, id) < (cursor.saleDate, cursor.id) — strict tuple compare
      // so a sale with the SAME date as the cursor row but later id is also
      // skipped (it was on the previous page).
      filters.push(
        sql`(${sales.saleDate}, ${sales.id}) < (${cursor.saleDate.toISOString()}::timestamptz, ${cursor.id})`,
      );
    }
    const rows = await tx
      .select()
      .from(sales)
      .where(and(...filters))
      .orderBy(desc(sales.saleDate), desc(sales.id))
      .limit(limit + 1);
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const nextCursor = hasMore
      ? encodeSaleCursor(page[page.length - 1]!)
      : null;
    return { data: page.map(rowToSale), nextCursor };
  });
}

export async function getSaleById(
  tenantId: string,
  saleId: string,
): Promise<Sale | null> {
  return withTenant(tenantId, async (tx) => {
    const [row] = await tx
      .select()
      .from(sales)
      .where(and(eq(sales.tenantId, tenantId), eq(sales.id, saleId)))
      .limit(1);
    return row ? rowToSale(row) : null;
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Sales — single-line record
// ─────────────────────────────────────────────────────────────────────────────

export interface RecordSaleInput {
  productId: string;
  quantitySold: number;
  pricePerUnit: number;
  note?: string;
  discountType?: DiscountType;
  discountValue?: number;
  customDate?: Date;
  invoiceId?: string;
  customerName?: string;
  customerPhone?: string;
  paymentMethod?: PaymentMethod;
  /** Optional amount the customer paid at the counter for a deferred sale.
   *  Ignored for non-deferred methods (they're always fully paid). Defaults
   *  to 0 when missing — i.e. full receipt deferred. */
  amountPaidNow?: number;
  /** The cashier/owner who recorded this sale. Powers staff performance reports. */
  recordedByUserId?: string;
  /** Branch the sale was rung up at. Required by the multi-branch rollout —
   *  callers must pass the active branch from `requireTenantWithBranch()`.
   *  Inventory is decremented from this branch only. */
  branchId: string;
  /** Digital collections (05 §4.7): the receiving account and payer hints of
   *  an instapay / wallet line. No parts on this legacy route. */
  collectionAccountId?: string;
  payerPhoneLast4?: string;
  payerReference?: string;
  /** Sale alerts (doc 16 §2): the recording device's parsed X-Alert-Origin
   *  — it is the one device that does not ring. */
  alertOrigin?: string | null;
  /** `X-Outbox-Replay: 1` — an offline sale syncing now (doc 16 §1.2). */
  outboxReplay?: boolean;
  /** Sales channel (migration 0057). Default 'store'. */
  channel?: "store" | "online";
  /** SEC-06 — see CartSaleOptions.authority. Omitted = none. */
  authority?: SaleAuthority;
  exceptionReason?: string;
}

export interface RecordSaleResult {
  saleId: string;
  /** "pending" when the line created or grew a collection part. */
  collectionStatus: "pending" | null;
  collectionIds: string[];
}

export async function recordSale(
  tenantId: string,
  input: RecordSaleInput,
): Promise<RecordSaleResult> {
  // SEC-06: same date / price rules as the cart route.
  const authority = input.authority ?? NO_SALE_AUTHORITY;
  const exceptions: SaleExceptionRecord[] = [];
  const dateException = checkSaleDate(input.customDate, new Date(), authority);
  if (dateException) exceptions.push(dateException);
  const result = await withTenant(tenantId, async (tx) => {
    const [product] = await tx
      .select()
      .from(products)
      .where(and(eq(products.tenantId, tenantId), eq(products.id, input.productId)))
      .limit(1);
    if (!product) {
      throw new DomainError("PRODUCT_NOT_FOUND", 400, {
        productId: input.productId,
      });
    }
    const priceException = checkUnitPrice(product, input.pricePerUnit, authority);
    if (priceException) exceptions.push(priceException);

    const subtotal = input.quantitySold * input.pricePerUnit;
    const discountAmount = calcLineDiscount(
      subtotal,
      input.discountType,
      input.discountValue,
    );
    const totalPrice = subtotal - discountAmount;
    // M-1: a non-owner's discount is allowed but audited.
    const discountRow = discountException(authority, {
      scope: "line",
      productId: input.productId,
      base: subtotal,
      amount: discountAmount,
      discountType: input.discountType ?? null,
      discountValue: input.discountValue ?? null,
    });
    if (discountRow) exceptions.push(discountRow);

    // Multi-store inventory: products carry their own per-branch qty. The
    // route already verified the product belongs to the active branch
    // (listProducts filters by branchId before the picker shows it), so we
    // just decrement.
    const nextBranchQty = await adjustProductStock(
      tx,
      tenantId,
      input.productId,
      -input.quantitySold,
    );

    const attrs = await loadAttributeSnapshot(tx, tenantId, input.productId);
    const paymentMethod: PaymentMethod = input.paymentMethod || "cash";
    const invoiceId = input.invoiceId || makeInvoiceId();

    const [created] = await tx
      .insert(sales)
      .values({
        tenantId,
        branchId: input.branchId,
        invoiceId,
        productId: input.productId,
        productName: product.name,
        categoryId: product.categoryId,
        attributesSnapshot: attrs,
        brand: product.brand ?? null,
        quantitySold: input.quantitySold,
        pricePerUnit: String(input.pricePerUnit),
        costPriceAtSale: product.costPrice ?? null,
        subtotal: String(subtotal),
        discountType: input.discountType ?? null,
        discountValue:
          input.discountValue != null ? String(input.discountValue) : null,
        discountAmount: discountAmount > 0 ? String(discountAmount) : null,
        totalPrice: String(totalPrice),
        saleDate: input.customDate ?? new Date(),
        note: input.note ?? null,
        customerName: input.customerName?.trim() || null,
        customerPhone: input.customerPhone?.trim() || null,
        paymentMethod,
        // Partial-payments semantics: non-deferred is always fully paid;
        // deferred starts at whatever the customer handed over at the
        // counter (often 0). is_paid mirrors amount_paid >= total.
        ...computePaidFields(paymentMethod, totalPrice, input.amountPaidNow),
        recordedByUserId: input.recordedByUserId ?? null,
        // Migration 0057.
        channel: input.channel ?? "store",
      })
      .returning({ id: sales.id });

    await tx.insert(productHistory).values({
      tenantId,
      productId: input.productId,
      productName: product.name,
      type: "sold",
      delta: -input.quantitySold,
      // History reflects the branch-level quantity-after, not the global
      // sum, so the per-branch stock journal stays sensible.
      quantityAfter: nextBranchQty,
    });

    exceptions.push(
      ...(await priceChangesBeforeSale(tx, {
        tenantId,
        actorUserId: input.recordedByUserId ?? null,
        overridePrice: authority.overridePrice,
        lines: [
          {
            productId: input.productId,
            pricePerUnit: input.pricePerUnit,
            updatedAt: product.updatedAt ?? null,
          },
        ],
      })),
    );
    await recordSaleExceptions(
      tx,
      {
        tenantId,
        branchId: input.branchId,
        actorUserId: input.recordedByUserId ?? null,
        source: "legacy_sale",
        invoiceId,
        saleId: created.id,
        reason: input.exceptionReason ?? null,
      },
      exceptions,
    );

    // Digital collections (05 §4.7): this legacy route is called once per
    // line with a shared client invoice id, so the single part ACCUMULATES
    // while pending (a decided part is flagged `total_changed` instead).
    let collection: SaleCollectionsResult = NO_SALE_COLLECTIONS;
    if (
      isDigitalMethod(paymentMethod) &&
      (await resolveCollectionsFeatures(tenantId, input.branchId, tx)).collections
    ) {
      collection = await createSaleCollections(tx, {
        tenantId,
        branchId: input.branchId,
        invoiceId,
        saleIds: [created.id],
        customerPhone: input.customerPhone?.trim() || null,
        method: paymentMethod,
        total: totalPrice,
        collectionAccountId: input.collectionAccountId ?? null,
        payerPhoneLast4: input.payerPhoneLast4 ?? null,
        payerReference: input.payerReference ?? null,
        rungAt: input.customDate ?? new Date(),
        customDate: !!input.customDate,
        recordedByUserId: input.recordedByUserId ?? null,
        mode: "accumulate",
      });
    }

    // Snapshot everything the post-commit fanout needs so we don't hold a
    // reference to `product` across the tx boundary.
    return {
      saleId: created.id,
      invoiceId,
      totalPrice,
      productName: product.name,
      priorQty: product.quantity,
      nextBranchQty,
      lowStockThreshold: product.lowStockThreshold,
      collection,
      customerName: input.customerName?.trim() || null,
    };
  });
  await bustInsightsCache(tenantId);

  const branchName = await resolveBranchName(tenantId, input.branchId);
  void fanoutEvent(tenantId, input.branchId, "sale.created", {
    invoiceId: result.invoiceId || result.saleId.slice(0, 8),
    totalEgp: result.totalPrice,
    lineCount: 1,
    branchName,
    link: "/sales",
    actorUserId: input.recordedByUserId ?? null,
  });
  // Sale alerts (doc 16): the cha-ching on every other shop device.
  void alertSale({
    tenantId,
    branchId: input.branchId,
    branchName,
    saleId: result.saleId,
    invoiceId: result.invoiceId,
    total: result.totalPrice,
    itemCount: input.quantitySold,
    paymentMethod: input.paymentMethod || "cash",
    sellerUserId: input.recordedByUserId ?? null,
    saleDate: input.customDate ?? new Date(),
    firstProductName: result.productName,
    lineCount: 1,
    origin: input.alertOrigin ?? null,
    outboxReplay: input.outboxReplay === true,
  });
  if (
    result.priorQty > result.lowStockThreshold &&
    result.nextBranchQty <= result.lowStockThreshold
  ) {
    void fanoutEvent(tenantId, input.branchId, "inventory.low_stock", {
      productName: result.productName,
      remainingQty: result.nextBranchQty,
      threshold: result.lowStockThreshold,
      branchName,
      link: "/inventory",
      actorUserId: input.recordedByUserId ?? null,
    });
  }
  // Only a newly INSERTED part notifies; a later line growing it does not.
  if (result.collection.insertedIds.length > 0) {
    void fanoutEvent(tenantId, input.branchId, "collection.pending", {
      invoiceId: result.invoiceId,
      sourceType: "sale",
      method: input.paymentMethod === "wallet" ? "wallet" : "instapay",
      amountEgp: result.collection.amountEgp,
      partsCount: result.collection.partsCount,
      accountLabel: result.collection.accountLabel,
      customerName: result.customerName,
      branchName: branchName ?? "",
      link: "/collections?status=pending",
      actorUserId: input.recordedByUserId ?? null,
    });
  }
  flushMatchEffects(tenantId, result.collection.matchEffects);

  return {
    saleId: result.saleId,
    collectionStatus: result.collection.collectionIds.length > 0 ? "pending" : null,
    collectionIds: result.collection.collectionIds,
  };
}

// Small helper — used by the fanout hooks to enrich payloads with the
// branch's display name. Returns null when the branch isn't found so
// callers can gracefully omit the field.
async function resolveBranchName(
  tenantId: string,
  branchId: string | null,
): Promise<string | null> {
  if (!branchId) return null;
  try {
    const rows = await withTenant(tenantId, async (tx) =>
      tx
        .select({ name: branchesTable.name })
        .from(branchesTable)
        .where(
          and(
            eq(branchesTable.tenantId, tenantId),
            eq(branchesTable.id, branchId),
          ),
        )
        .limit(1),
    );
    return rows[0]?.name ?? null;
  } catch {
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Sales — cart (multi-line, shared invoice, proportional order discount)
// ─────────────────────────────────────────────────────────────────────────────

export interface CartSaleLineInput {
  productId: string;
  quantity: number;
  pricePerUnit: number;
  lineDiscountType?: DiscountType;
  lineDiscountValue?: number;
}

export interface CartSaleOptions {
  note?: string;
  orderDiscountType?: DiscountType;
  orderDiscountValue?: number;
  customDate?: Date;
  customerName?: string;
  customerPhone?: string;
  paymentMethod?: PaymentMethod;
  /** The cashier/owner who recorded this sale. Powers staff performance reports. */
  recordedByUserId?: string;
  /** Branch the sale was rung up at. Required by the multi-branch rollout —
   *  every line decrements inventory at this branch only. */
  branchId: string;
  /** Optional client-supplied invoice id. Used by the offline POS so the
   *  cashier sees the same invoice number on the receipt regardless of
   *  whether the sale synced immediately or hours later. Server picks one
   *  itself when omitted. */
  invoiceId?: string;
  /** Role of the recorder — used to decide if cash sales without an open
   *  shift should auto-open an owner-desk shift (owners) or 409 (cashiers).
   *  Optional; defaults to non-owner. */
  recordedByRole?: "owner" | "staff" | null;
  /** Loyalty redemption from the customer's wallet. Both default to 0. The
   *  cart endpoint refuses if customerPhone is missing or balance is short.
   *  Each is applied to the cart total as a discount; the redemption value
   *  in EGP is `redeemPoints * loyaltyEgpPerPoint + applyCreditEgp`. */
  redeemPoints?: number;
  applyCreditEgp?: number;
  /** For deferred sales: amount the customer paid at the counter. Allocated
   *  proportionally across line items so the per-customer outstanding total
   *  reflects exactly the unpaid remainder. Ignored for non-deferred sales
   *  (those are always fully paid). Defaults to 0. */
  amountPaidNow?: number;
  /** Sales channel (migration 0057). Default 'store'. Written on EVERY line
   *  of the cart; analytics splits by this. */
  channel?: "store" | "online";
  /** S7 (doc 06 §6.5): the offline POS replaying a sale the customer already
   *  walked out with. When true, a line that exceeds stock still books —
   *  the product is driven to 0 and a discrepancy row is appended to
   *  product_history ("oversell: requested N, available M, …"). Interactive
   *  online sales keep the hard INSUFFICIENT_STOCK 400 (default false). */
  allowOversell?: boolean;
  /** The validated Idempotency-Key of the request (doc 14 §10 M3). Written
   *  on the cart's FIRST sales row under the partial unique index
   *  sales_tenant_idempotency_key_idx (migration 0054), so a retry that
   *  outlives (or never reaches) the Redis entry fails the anchor INSERT
   *  with 23505 — inside the transaction, before any other line or stock
   *  change commits — and the route answers with the existing cart. */
  idempotencyKey?: string;
  /** Digital collections (03 §B.17, 05 §4.6) — instapay / wallet only; the
   *  server never requires them ("book and flag, never refuse"). */
  collectionAccountId?: string;
  payerPhoneLast4?: string;
  payerReference?: string;
  /** Split transfers (Q5): 1..4 parts; Σ below the total = cash remainder. */
  collectionParts?: CollectionPartInput[];
  /** Sale alerts (doc 16 §2): the recording device's parsed X-Alert-Origin
   *  — it is the one device that does not ring. */
  alertOrigin?: string | null;
  /** `X-Outbox-Replay: 1` — an offline sale syncing now (doc 16 §1.2). */
  outboxReplay?: boolean;
  /** SEC-06: which exceptions (price override, backdate, oversell) the
   *  recorder may use — from `saleAuthorityFor(session)`. Omitted = none
   *  (fail closed). Every exception used lands in `sale_exceptions`. */
  authority?: SaleAuthority;
  /** Optional free-text justification stored with each exception row. */
  exceptionReason?: string;
}

export interface CartSaleLineSummary {
  productName: string;
  quantity: number;
  pricePerUnit: number;
  lineTotal: number;
}

export interface CartSaleResult {
  invoiceId: string;
  saleIds: string[];
  /** Per-line readable summary, useful for activity logs / receipts. */
  lines: CartSaleLineSummary[];
  /** Final total (after all discounts), in tenant currency. */
  total: number;
  paymentMethod: PaymentMethod;
  /** 'store' | 'online' — the channel the cart was rung on (migration 0057). */
  channel: "store" | "online";
  customerName: string | null;
  customerPhone: string | null;
  note: string | null;
  /** S7: products this cart sold past their shelf (allowOversell only);
   *  empty for every ordinary sale. Mirrors the stock_discrepancies rows. */
  oversold: {
    productId: string;
    productName: string;
    requested: number;
    available: number;
  }[];
  /** Digital collections: "pending" when ≥ 1 part was created, else null
   *  (not a digital sale, feature off, or a zero total). */
  collectionStatus: "pending" | null;
  /** One id per part, in part order; [] when none. */
  collectionIds: string[];
}

export async function recordCartSale(
  tenantId: string,
  lines: CartSaleLineInput[],
  options: CartSaleOptions,
): Promise<CartSaleResult> {
  return withSpan(
    "repo.sale.record_cart",
    {
      "matgary.tenant_id": tenantId,
      "matgary.branch_id": options.branchId,
      "matgary.cart.line_count": lines.length,
      "matgary.cart.payment_method": options.paymentMethod ?? "cash",
    },
    () => recordCartSaleImpl(tenantId, lines, options),
  );
}

async function recordCartSaleImpl(
  tenantId: string,
  lines: CartSaleLineInput[],
  options: CartSaleOptions,
): Promise<CartSaleResult> {
  if (lines.length === 0) throw new DomainError("CART_EMPTY", 400);
  // Honour a client-supplied invoice id when valid (offline POS uses this
  // so the receipt the cashier handed the customer matches the eventual
  // server record). Falls back to a fresh server-generated id otherwise.
  const invoiceId =
    options.invoiceId && /^[A-Za-z0-9_\-:.]{4,80}$/.test(options.invoiceId)
      ? options.invoiceId
      : makeInvoiceId();
  const saleDate = options.customDate ?? new Date();
  const paymentMethod: PaymentMethod = options.paymentMethod || "cash";
  // SEC-06: the server, not the client, decides whether a sale may sit
  // outside the normal date window, carry a non-list price or oversell.
  const authority = options.authority ?? NO_SALE_AUTHORITY;
  const exceptions: SaleExceptionRecord[] = [];
  const dateException = checkSaleDate(options.customDate, new Date(), authority);
  if (dateException) exceptions.push(dateException);

  const result = await withTenant(tenantId, async (tx) => {
    type Pre = {
      line: CartSaleLineInput;
      product: typeof products.$inferSelect;
      attrs: Record<string, string>;
      lineSubtotal: number;
      lineDiscount: number;
    };

    // Bulk-load every product + every attribute snapshot in two queries
    // instead of two per line. Mixed product IDs collapse via the Map; a
    // duplicate line just hits the same Map entry without an extra read.
    //
    // FOR UPDATE, in id order: the stock check below and the decrement in
    // the line loop must see the same, current quantity, so every product
    // in the cart stays locked until commit (audit 2026-12, B1). A fixed
    // lock order means two carts sharing products queue instead of
    // deadlocking.
    const productIds = Array.from(new Set(lines.map((l) => l.productId)));
    const productRows = await tx
      .select()
      .from(products)
      .where(
        and(eq(products.tenantId, tenantId), inArray(products.id, productIds)),
      )
      .orderBy(products.id)
      .for("update");
    const productById = new Map(productRows.map((p) => [p.id, p] as const));
    const attrsByProductId = await loadAttributeSnapshotsBulk(
      tx,
      tenantId,
      productIds,
    );

    // Aggregate the requested quantity per product across all cart lines.
    // We compare TOTAL request vs available stock — splitting a "buy 5"
    // across two cart lines must still respect the 4-in-stock limit.
    const requestedByProductId = new Map<string, number>();
    for (const line of lines) {
      requestedByProductId.set(
        line.productId,
        (requestedByProductId.get(line.productId) ?? 0) + line.quantity,
      );
    }

    const pre: Pre[] = [];
    let cartGross = 0;
    // S7: products this cart takes past their stock (allowOversell only).
    const oversold = new Map<
      string,
      {
        productName: string;
        requested: number;
        /** Shelf as shown to the cashier (never negative). */
        available: number;
        /** Raw pre-cart quantity — the ledger reconciles from THIS, since a
         *  shelf can already be below zero (allowNegative adjustments). */
        priorQty: number;
      }
    >();

    for (const line of lines) {
      const p = productById.get(line.productId);
      if (!p) {
        throw new DomainError("PRODUCT_NOT_FOUND", 400, {
          productId: line.productId,
        });
      }

      // Multi-store: each product belongs to exactly one branch. Refuse a
      // cart line that mixes branches with the active sale context — that
      // would silently move inventory across stores.
      if (p.branchId !== options.branchId) {
        throw new DomainError("PRODUCT_WRONG_BRANCH", 400, {
          productId: p.id,
          productName: p.name,
        });
      }

      const totalRequested = requestedByProductId.get(line.productId) ?? line.quantity;
      if (p.quantity < totalRequested) {
        if (!options.allowOversell) {
          throw new DomainError("INSUFFICIENT_STOCK", 400, {
            productId: p.id,
            productName: p.name,
            requested: totalRequested,
            available: p.quantity,
          });
        }
        // SEC-06: selling past the shelf is an owner-granted exception. The
        // flag (or an Idempotency-Key, or X-Outbox-Replay) never grants it.
        if (!authority.oversell) {
          throw new DomainError("OVERSELL_FORBIDDEN", 403, {
            productId: p.id,
            productName: p.name,
            requested: totalRequested,
            available: p.quantity,
            permission: "oversell",
          });
        }
        oversold.set(p.id, {
          productName: p.name,
          requested: totalRequested,
          available: Math.max(0, p.quantity),
          priorQty: p.quantity,
        });
      }

      // SEC-06: the unit price must be the catalogue price (to the piaster)
      // unless the recorder holds override_price. Discounts stay the normal
      // way to sell for less.
      const priceException = checkUnitPrice(p, line.pricePerUnit, authority);
      if (priceException) exceptions.push(priceException);

      const lineSubtotal = line.quantity * line.pricePerUnit;
      const lineDiscount = calcLineDiscount(
        lineSubtotal,
        line.lineDiscountType,
        line.lineDiscountValue,
      );
      cartGross += lineSubtotal - lineDiscount;

      const attrs = attrsByProductId.get(line.productId) ?? {};
      pre.push({ line, product: p, attrs, lineSubtotal, lineDiscount });
    }

    // Order-level discount needs to remain mutable — the loyalty step below
    // layers redeemed points + applied credit on top before the per-line
    // proportional allocation runs.
    let orderDiscountTotal = calcOrderDiscount(
      cartGross,
      options.orderDiscountType,
      options.orderDiscountValue,
    );
    // M-1: the cashier-chosen order discount (before loyalty is layered on).
    const orderDiscountRow = discountException(authority, {
      scope: "order",
      base: cartGross,
      amount: orderDiscountTotal,
      discountType: options.orderDiscountType ?? null,
      discountValue: options.orderDiscountValue ?? null,
    });

    // ── Loyalty redemption pre-check ───────────────────────────────────
    // We resolve points + credit redemption BEFORE the per-line allocation
    // loop so the customer-facing total reflects the discount. Wallet
    // balances are mutated AFTER the sale rows are inserted (so the
    // events can carry the saleIds for traceability).
    const customerPhoneNorm = options.customerPhone?.trim() || null;
    const requestedPoints = Math.max(
      0,
      Math.floor(Number(options.redeemPoints ?? 0)),
    );
    const requestedCredit = Math.max(0, Number(options.applyCreditEgp ?? 0));
    let pointsToRedeem = 0;
    let creditToApplyEgp = 0;
    let loyaltyDiscountEgp = 0;
    if (requestedPoints > 0 || requestedCredit > 0) {
      if (!customerPhoneNorm) {
        throw new DomainError("LOYALTY_REQUIRES_CUSTOMER_PHONE", 400);
      }
      // Read the active branch's loyalty config + the customer's wallet
      // in the same tx so we don't race a concurrent grant/redeem.
      const [setting] = await tx
        .select({
          enabled: shopSettings.loyaltyEnabled,
          egpPerPoint: shopSettings.loyaltyEgpPerPoint,
        })
        .from(shopSettings)
        .where(
          and(
            eq(shopSettings.tenantId, tenantId),
            eq(shopSettings.branchId, options.branchId),
          ),
        )
        .limit(1);
      if (!setting?.enabled) {
        throw new DomainError("LOYALTY_DISABLED_FOR_BRANCH", 400);
      }
      const egpPerPoint = Number(setting.egpPerPoint ?? 0);
      pointsToRedeem = requestedPoints;
      creditToApplyEgp = requestedCredit;
      loyaltyDiscountEgp =
        Math.round(pointsToRedeem * egpPerPoint * 100) / 100 +
        creditToApplyEgp;
      // Cap the loyalty discount to whatever's left after order-level
      // discount — we never want negative-total invoices.
      const remaining = cartGross - orderDiscountTotal;
      if (loyaltyDiscountEgp > remaining) {
        loyaltyDiscountEgp = remaining;
        // Re-derive the redemption amounts so the wallet only burns what
        // actually got used. Prefer to keep credit (more flexible) and
        // trim points first.
        const wantedFromPoints = pointsToRedeem * egpPerPoint;
        if (creditToApplyEgp >= remaining) {
          creditToApplyEgp = remaining;
          pointsToRedeem = 0;
        } else {
          const fromPoints = remaining - creditToApplyEgp;
          pointsToRedeem =
            egpPerPoint > 0 ? Math.floor(fromPoints / egpPerPoint) : 0;
        }
        // Recompute exact discount using the trimmed values.
        loyaltyDiscountEgp =
          Math.round(pointsToRedeem * egpPerPoint * 100) / 100 +
          creditToApplyEgp;
      }
      // Treat loyalty as another order-level discount layer for the
      // proportional per-line allocation. Receipts show a combined
      // "discount" line; the wallet events table is the structured trail.
      orderDiscountTotal = Math.min(
        cartGross,
        orderDiscountTotal + loyaltyDiscountEgp,
      );
    }

    const saleIds: string[] = [];
    const lineSummaries: CartSaleLineSummary[] = [];
    let cartTotal = 0;
    let allocated = 0;
    // Track the LAST post-decrement quantity per product so the post-commit
    // low-stock fanout can compare against `product.quantity` (pre-cart). A
    // single cart can have multiple lines for the same SKU — only the final
    // remaining matters for the threshold check.
    const finalQtyByProduct = new Map<
      string,
      { productName: string; priorQty: number; threshold: number; nextQty: number }
    >();

    // Partial payments: distribute the cashier-entered "amount paid now"
    // proportionally across the lines so per-customer outstanding math is
    // a plain sum across rows. Non-deferred = always fully paid (every
    // line's amount_paid = its totalPrice).
    const cartFinalTotal = Math.max(0, cartGross - orderDiscountTotal);
    const requestedPaidNow =
      paymentMethod === "deferred"
        ? Math.max(0, Math.min(Number(options.amountPaidNow ?? 0), cartFinalTotal))
        : cartFinalTotal;
    let paidRemaining = requestedPaidNow;

    for (let i = 0; i < pre.length; i++) {
      const p = pre[i];
      const afterLine = p.lineSubtotal - p.lineDiscount;
      const sharePct = cartGross > 0 ? afterLine / cartGross : 0;
      let allocation =
        i === pre.length - 1
          ? orderDiscountTotal - allocated
          : Math.round(orderDiscountTotal * sharePct);
      allocation = Math.max(0, Math.min(allocation, afterLine));
      allocated += allocation;
      const totalLineDiscount = p.lineDiscount + allocation;
      const totalPrice = p.lineSubtotal - totalLineDiscount;

      // Per-line slice of the customer's down payment. Proportional to the
      // line's share of the cart final total; the last line picks up the
      // rounding remainder so the sum exactly equals requestedPaidNow. We
      // ALWAYS clamp to `totalPrice` (including the last line) — the new
      // CHECK constraint `amount_paid <= total_price` would otherwise
      // reject the insert if rounding pushed the remainder a cent above
      // the last line's total. The dropped cents (rare; bounded by
      // pre.length × 0.01 EGP) are an accepted rounding artifact.
      const isLastLine = i === pre.length - 1;
      const linePaid = Math.min(
        totalPrice,
        isLastLine
          ? paidRemaining
          : cartFinalTotal > 0
            ? Math.round(
                ((requestedPaidNow * totalPrice) / cartFinalTotal) * 100,
              ) / 100
            : 0,
      );
      paidRemaining = Math.max(0, paidRemaining - linePaid);

      // Decrement the product's qty directly (multi-store: the product
      // already belongs to options.branchId, verified in the pre-loop).
      const nextBranchQty = await adjustProductStock(
        tx,
        tenantId,
        p.line.productId,
        -p.line.quantity,
        { floorAtZero: oversold.has(p.line.productId) },
      );

      const [created] = await tx
        .insert(sales)
        .values({
          tenantId,
          branchId: options.branchId,
          invoiceId,
          productId: p.line.productId,
          productName: p.product.name,
          categoryId: p.product.categoryId,
          attributesSnapshot: p.attrs,
          brand: p.product.brand ?? null,
          quantitySold: p.line.quantity,
          pricePerUnit: String(p.line.pricePerUnit),
          costPriceAtSale: p.product.costPrice ?? null,
          subtotal: String(p.lineSubtotal),
          discountType:
            totalLineDiscount > 0
              ? p.line.lineDiscountType ??
                (options.orderDiscountType === "percentage"
                  ? "percentage"
                  : "fixed")
              : null,
          discountValue:
            totalLineDiscount > 0 && p.line.lineDiscountValue
              ? String(p.line.lineDiscountValue)
              : null,
          discountAmount: totalLineDiscount > 0 ? String(totalLineDiscount) : null,
          totalPrice: String(totalPrice),
          saleDate,
          note: options.note ?? null,
          customerName: options.customerName?.trim() || null,
          customerPhone: options.customerPhone?.trim() || null,
          paymentMethod,
          ...computePaidFields(paymentMethod, totalPrice, linePaid),
          recordedByUserId: options.recordedByUserId ?? null,
          // Anchor row only — see CartSaleOptions.idempotencyKey.
          idempotencyKey: i === 0 ? options.idempotencyKey ?? null : null,
          // Migration 0057 — written on every line of the cart.
          channel: options.channel ?? "store",
        })
        .returning({ id: sales.id });

      saleIds.push(created.id);
      // M-1: the line's own discount (the order-discount share is recorded
      // once for the cart below).
      const lineDiscountRow = discountException(authority, {
        scope: "line",
        productId: p.line.productId,
        base: p.lineSubtotal,
        amount: p.lineDiscount,
        discountType: p.line.lineDiscountType ?? null,
        discountValue: p.line.lineDiscountValue ?? null,
      });
      if (lineDiscountRow) exceptions.push({ ...lineDiscountRow, saleId: created.id });
      lineSummaries.push({
        productName: p.product.name,
        quantity: p.line.quantity,
        pricePerUnit: p.line.pricePerUnit,
        lineTotal: totalPrice,
      });
      cartTotal += totalPrice;

      await tx.insert(productHistory).values({
        tenantId,
        productId: p.line.productId,
        productName: p.product.name,
        type: "sold",
        delta: -p.line.quantity,
        quantityAfter: nextBranchQty,
      });

      finalQtyByProduct.set(p.line.productId, {
        productName: p.product.name,
        // `p.product.quantity` is the pre-cart snapshot (loaded once above,
        // never mutated in the loop), so it's stable across repeated lines
        // for the same product.
        priorQty: p.product.quantity,
        threshold: p.product.lowStockThreshold,
        nextQty: nextBranchQty,
      });
    }

    // S7 discrepancy audit, one per oversold product:
    //  1. a product_history row that RECONCILES the ledger. The per-line
    //     "sold" rows above already carry -requested; the product actually
    //     landed on 0, so the phantom shortfall (units sold that were never
    //     on the shelf) is booked back with a POSITIVE delta —
    //     prior - requested + (requested - prior) = 0 = quantityAfter.
    //     Typed "restocked" so every history view renders it; the note
    //     prefix says what it really is.
    //  2. a stock_discrepancies row (doc 02 S13) — the queryable record the
    //     owner reviews, so nobody has to parse the note.
    const oversoldSummary: CartSaleResult["oversold"] = [];
    for (const [productId, o] of oversold) {
      const nextQty = finalQtyByProduct.get(productId)?.nextQty ?? 0;
      const note = `oversell: requested ${o.requested}, available ${o.available}, offline sale ${invoiceId}`;
      await tx.insert(productHistory).values({
        tenantId,
        productId,
        productName: o.productName,
        type: "restocked",
        delta: o.requested - o.priorQty,
        quantityAfter: nextQty,
        note,
      });
      await tx.insert(stockDiscrepancies).values({
        tenantId,
        branchId: options.branchId,
        productId,
        productName: o.productName,
        invoiceId,
        requested: o.requested,
        available: o.available,
        recordedByUserId: options.recordedByUserId ?? null,
      });
      oversoldSummary.push({
        productId,
        productName: o.productName,
        requested: o.requested,
        available: o.available,
      });
      exceptions.push({
        kind: "oversell",
        productId,
        originalValue: String(o.priorQty),
        overriddenValue: String(o.requested),
      });
    }

    if (orderDiscountRow) exceptions.push(orderDiscountRow);
    // M-2: a product whose list price this seller lowered just before.
    exceptions.push(
      ...(await priceChangesBeforeSale(tx, {
        tenantId,
        actorUserId: options.recordedByUserId ?? null,
        overridePrice: authority.overridePrice,
        lines: pre.map((x, i) => ({
          productId: x.line.productId,
          pricePerUnit: x.line.pricePerUnit,
          updatedAt: x.product.updatedAt ?? null,
          saleId: saleIds[i] ?? null,
        })),
      })),
    );

    // SEC-06 audit: every exception this cart used, in the same transaction.
    await recordSaleExceptions(
      tx,
      {
        tenantId,
        branchId: options.branchId,
        actorUserId: options.recordedByUserId ?? null,
        source: "cart",
        invoiceId,
        saleId: saleIds[0] ?? null,
        reason: options.exceptionReason ?? null,
      },
      exceptions,
    );

    // ── Loyalty post-pass ─────────────────────────────────────────────
    // 1. Burn the redeemed points / credit (events tagged with the first
    //    sale id from this invoice for traceability).
    // 2. Award points on the FINAL paid amount (after every discount,
    //    including the loyalty discount itself — points never compound).
    if (customerPhoneNorm && (pointsToRedeem > 0 || creditToApplyEgp > 0)) {
      const baseCtx = {
        tenantId,
        branchId: options.branchId,
        customerPhone: customerPhoneNorm,
        customerName: options.customerName?.trim() || null,
        actorUserId: options.recordedByUserId ?? null,
        relatedSaleId: saleIds[0] ?? null,
      };
      if (pointsToRedeem > 0) {
        await walletRedeemPoints(tx, baseCtx, pointsToRedeem);
      }
      if (creditToApplyEgp > 0) {
        await walletApplyCredit(tx, baseCtx, creditToApplyEgp);
      }
    }

    if (
      customerPhoneNorm &&
      paymentMethod !== "deferred" &&
      cartTotal > 0
    ) {
      // Read loyalty earn rate. Settings might not exist yet for a brand
      // new branch — silently skip in that case.
      const [setting] = await tx
        .select({
          enabled: shopSettings.loyaltyEnabled,
          pointsPerEgp: shopSettings.loyaltyPointsPerEgp,
        })
        .from(shopSettings)
        .where(
          and(
            eq(shopSettings.tenantId, tenantId),
            eq(shopSettings.branchId, options.branchId),
          ),
        )
        .limit(1);
      if (setting?.enabled) {
        const rate = Number(setting.pointsPerEgp ?? 0);
        const earned = Math.floor(cartTotal * rate);
        if (earned > 0) {
          await walletEarnPoints(
            tx,
            {
              tenantId,
              branchId: options.branchId,
              customerPhone: customerPhoneNorm,
              customerName: options.customerName?.trim() || null,
              actorUserId: options.recordedByUserId ?? null,
              relatedSaleId: saleIds[0] ?? null,
            },
            earned,
          );
        }
      }
    }

    // ── Digital collections (05 §4.6) ─────────────────────────────────
    // After every line exists (anchor id, final total and normalised phone
    // are known). "Book and flag, never refuse": createSaleCollections only
    // throws on programmer errors, so a collection problem can never turn a
    // queued offline sale into a terminal 4xx. Skipped entirely (no query)
    // while COLLECTIONS_ENABLED does not admit the tenant.
    let collection: SaleCollectionsResult = NO_SALE_COLLECTIONS;
    if (
      isDigitalMethod(paymentMethod) &&
      (await resolveCollectionsFeatures(tenantId, options.branchId, tx)).collections
    ) {
      collection = await createSaleCollections(tx, {
        tenantId,
        branchId: options.branchId,
        invoiceId,
        saleIds,
        customerPhone: customerPhoneNorm,
        method: paymentMethod,
        total: cartTotal,
        collectionAccountId: options.collectionAccountId ?? null,
        collectionParts: options.collectionParts ?? null,
        payerPhoneLast4: options.payerPhoneLast4 ?? null,
        payerReference: options.payerReference ?? null,
        rungAt: saleDate,
        customDate: !!options.customDate,
        recordedByUserId: options.recordedByUserId ?? null,
      });
    }

    return {
      invoiceId,
      saleIds,
      lines: lineSummaries,
      total: cartTotal,
      paymentMethod,
      customerName: options.customerName?.trim() || null,
      customerPhone: options.customerPhone?.trim() || null,
      note: options.note ?? null,
      oversold: oversoldSummary,
      lowStockCrossings: Array.from(finalQtyByProduct.values()).filter(
        (f) => f.priorQty > f.threshold && f.nextQty <= f.threshold,
      ),
      // Internal: never serialised (stripped from the CartSaleResult below).
      collection,
    };
  });
  await bustInsightsCache(tenantId);

  const branchName = await resolveBranchName(tenantId, options.branchId);
  void fanoutEvent(tenantId, options.branchId, "sale.created", {
    invoiceId: result.invoiceId,
    totalEgp: result.total,
    lineCount: result.lines.length,
    branchName,
    link: "/sales",
    actorUserId: options.recordedByUserId ?? null,
  });
  // Sale alerts (doc 16): the cha-ching on every other shop device. Transfer
  // (instapay / wallet) sales book now and ring now; the body names the method.
  if (result.saleIds[0]) {
    void alertSale({
      tenantId,
      branchId: options.branchId,
      branchName,
      saleId: result.saleIds[0],
      invoiceId: result.invoiceId,
      total: result.total,
      itemCount: result.lines.reduce((n, l) => n + l.quantity, 0),
      paymentMethod: result.paymentMethod,
      sellerUserId: options.recordedByUserId ?? null,
      saleDate,
      firstProductName: result.lines[0]?.productName ?? null,
      lineCount: result.lines.length,
      origin: options.alertOrigin ?? null,
      outboxReplay: options.outboxReplay === true,
    });
  }
  for (const cross of result.lowStockCrossings) {
    void fanoutEvent(tenantId, options.branchId, "inventory.low_stock", {
      productName: cross.productName,
      remainingQty: cross.nextQty,
      threshold: cross.threshold,
      branchName,
      link: "/inventory",
      actorUserId: options.recordedByUserId ?? null,
    });
  }
  if (result.collection.collectionIds.length > 0) {
    void fanoutEvent(tenantId, options.branchId, "collection.pending", {
      invoiceId: result.invoiceId,
      sourceType: "sale",
      method: result.paymentMethod === "wallet" ? "wallet" : "instapay",
      amountEgp: result.collection.amountEgp,
      partsCount: result.collection.partsCount,
      accountLabel: result.collection.accountLabel,
      customerName: result.customerName,
      branchName: branchName ?? "",
      link: "/collections?status=pending",
      actorUserId: options.recordedByUserId ?? null,
    });
  }
  // 07 (M2) logs, fans out and busts for credits reverse-matched inside the
  // transaction; a no-op in M1. Never throws.
  flushMatchEffects(tenantId, result.collection.matchEffects);

  return {
    invoiceId: result.invoiceId,
    saleIds: result.saleIds,
    lines: result.lines,
    total: result.total,
    paymentMethod: result.paymentMethod,
    channel: options.channel ?? "store",
    customerName: result.customerName,
    customerPhone: result.customerPhone,
    note: result.note,
    oversold: result.oversold,
    collectionStatus: result.collection.collectionIds.length > 0 ? "pending" : null,
    collectionIds: result.collection.collectionIds,
  };
}

/**
 * The cart a given Idempotency-Key already booked, rebuilt from its sales
 * rows into the same shape `recordCartSale` returned the first time — what
 * POST /api/sales/cart answers when the anchor INSERT hit
 * sales_tenant_idempotency_key_idx (doc 14 §10 M3). Null when no cart
 * carries the key for this tenant.
 *
 * Fidelity: every field a replay needs (invoice, sale ids, lines, total,
 * payment, customer, note) comes straight off the rows. `oversold` is not
 * persisted per cart and comes back empty; `saleIds` are ordered by
 * insertion (sale_date, then id) — the anchor row first.
 */
export interface ReplayedCartSale {
  /** Exactly the body the original 201 carried. */
  sale: CartSaleResult;
  /** Who booked it — the replay must come from the same user. */
  recordedByUserId: string | null;
  /** (productId, quantity) per row, so the route can tell a genuine retry
   *  from a different cart reusing the key when Redis has no fingerprint. */
  lineKeys: { productId: string; quantity: number }[];
}

export async function findCartSaleByIdempotencyKey(
  tenantId: string,
  idempotencyKey: string,
): Promise<ReplayedCartSale | null> {
  return withTenant(tenantId, async (tx) => {
    const [anchor] = await tx
      .select({ invoiceId: sales.invoiceId, id: sales.id })
      .from(sales)
      .where(
        and(eq(sales.tenantId, tenantId), eq(sales.idempotencyKey, idempotencyKey)),
      )
      .limit(1);
    if (!anchor) return null;
    const rows = anchor.invoiceId
      ? await tx
          .select()
          .from(sales)
          .where(and(eq(sales.tenantId, tenantId), eq(sales.invoiceId, anchor.invoiceId)))
          .orderBy(sales.saleDate, sales.id)
      : await tx
          .select()
          .from(sales)
          .where(and(eq(sales.tenantId, tenantId), eq(sales.id, anchor.id)));
    if (rows.length === 0) return null;
    // Anchor first regardless of uuid order — it is the line the key names.
    rows.sort((a, b) => (a.id === anchor.id ? -1 : b.id === anchor.id ? 1 : 0));
    const first = rows[0]!;
    const lines: CartSaleLineSummary[] = rows.map((r) => ({
      productName: r.productName,
      quantity: r.quantitySold,
      pricePerUnit: Number(r.pricePerUnit),
      lineTotal: Number(r.totalPrice),
    }));
    // Digital collections: the ids the first 201 carried, and "pending" as it
    // said then — even if a part was decided since (the replay contract is
    // "the original body").
    const collectionIds = anchor.invoiceId
      ? await saleCollectionIdsForInvoice(tx, tenantId, anchor.invoiceId)
      : [];
    return {
      sale: {
        invoiceId: anchor.invoiceId ?? "",
        saleIds: rows.map((r) => r.id),
        lines,
        total: Math.round(lines.reduce((s, l) => s + l.lineTotal, 0) * 100) / 100,
        paymentMethod: (first.paymentMethod ?? "cash") as PaymentMethod,
        channel: (first.channel === "online" ? "online" : "store") as "store" | "online",
        customerName: first.customerName,
        customerPhone: first.customerPhone,
        note: first.note,
        oversold: [],
        collectionStatus: collectionIds.length > 0 ? "pending" : null,
        collectionIds,
      },
      recordedByUserId: first.recordedByUserId,
      lineKeys: rows.map((r) => ({ productId: r.productId, quantity: r.quantitySold })),
    };
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Sales — update / void / mark paid
// ─────────────────────────────────────────────────────────────────────────────

export interface UpdateSaleInput {
  quantitySold?: number;
  pricePerUnit?: number;
  discountType?: DiscountType | null;
  discountValue?: number | null;
  note?: string | null;
  saleDate?: Date;
}

/** SEC-06: who is editing and which exceptions they may use. Omitted =
 *  none (fail closed): the edit may not move the price off both the booked
 *  and the catalogue price, move the date outside the window, or raise the
 *  quantity past the shelf. */
export interface UpdateSaleActor {
  actorUserId: string | null;
  branchId?: string | null;
  authority: SaleAuthority;
  exceptionReason?: string | null;
}

export async function updateSale(
  tenantId: string,
  saleId: string,
  patch: UpdateSaleInput,
  actor?: UpdateSaleActor,
): Promise<void> {
  const authority = actor?.authority ?? NO_SALE_AUTHORITY;
  const now = new Date();
  await withTenant(tenantId, async (tx) => {
    const [existing] = await tx
      .select({ id: sales.id })
      .from(sales)
      .where(and(eq(sales.tenantId, tenantId), eq(sales.id, saleId)))
      .limit(1);
    if (!existing) throw new Error("البيع غير موجود");
    // Digital collections: lock the invoice's parts before the line (the
    // decision paths' order, 05 §4.9); onSaleUpdated runs after the UPDATE.
    await lockCollectionsForSales(tx, tenantId, [saleId]);
    // Then the line itself, FOR UPDATE: the stock give-back below is
    // oldQty − newQty, so two edits of the same line must not both read the
    // same oldQty (audit 2026-12, B1). Parts → line → product, the order
    // returns use too.
    const [sale] = await tx
      .select()
      .from(sales)
      .where(and(eq(sales.tenantId, tenantId), eq(sales.id, saleId)))
      .limit(1)
      .for("update");
    if (!sale) throw new Error("البيع غير موجود");

    const oldQty = sale.quantitySold;
    const newQty = patch.quantitySold ?? oldQty;
    // L-C6 (second review): units already returned went back to the shelf;
    // a line cannot be edited below them, or the stock give-back below
    // (oldQty − newQty) would restock units a second time.
    const returnedQty = sale.returnedQuantity ?? 0;
    if (newQty < returnedQty) {
      throw new DomainError("QUANTITY_BELOW_RETURNED", 400, {
        quantitySold: newQty,
        returnedQuantity: returnedQty,
      });
    }
    const newPrice = patch.pricePerUnit ?? Number(sale.pricePerUnit);

    // SEC-06 exceptions on an edit.
    const exceptions: SaleExceptionRecord[] = [];
    if (
      patch.pricePerUnit !== undefined &&
      toPiasters(patch.pricePerUnit) !== toPiasters(sale.pricePerUnit)
    ) {
      // Moving a line back to the catalogue price is a correction, not an
      // override; anything else needs override_price.
      const [prod] = await tx
        .select({ id: products.id, name: products.name, price: products.price })
        .from(products)
        .where(and(eq(products.tenantId, tenantId), eq(products.id, sale.productId)))
        .limit(1);
      const listPiasters = prod ? toPiasters(prod.price) : null;
      if (listPiasters !== toPiasters(patch.pricePerUnit)) {
        if (!authority.overridePrice) {
          throw new DomainError("PRICE_OVERRIDE_FORBIDDEN", 403, {
            productId: sale.productId,
            productName: sale.productName,
            listPrice: prod ? Number(prod.price) : null,
            pricePerUnit: patch.pricePerUnit,
            permission: "override_price",
          });
        }
        exceptions.push({
          kind: "price_override",
          productId: sale.productId,
          originalValue: (toPiasters(sale.pricePerUnit) / 100).toFixed(2),
          overriddenValue: (toPiasters(patch.pricePerUnit) / 100).toFixed(2),
        });
      }
    }
    if (patch.saleDate && patch.saleDate.getTime() !== sale.saleDate.getTime()) {
      const dateException = checkSaleDate(patch.saleDate, now, authority);
      if (dateException) {
        exceptions.push({ ...dateException, originalValue: sale.saleDate.toISOString() });
      }
    }
    const newDiscType =
      patch.discountType === undefined
        ? (sale.discountType as DiscountType | null)
        : patch.discountType;
    const newDiscVal =
      patch.discountValue === undefined
        ? (sale.discountValue ? Number(sale.discountValue) : null)
        : patch.discountValue;

    const subtotal = newQty * newPrice;
    let discountAmount = 0;
    if (newDiscType && typeof newDiscVal === "number" && newDiscVal > 0) {
      discountAmount =
        newDiscType === "percentage"
          ? Math.round((subtotal * newDiscVal) / 100)
          : newDiscVal;
    }
    discountAmount = Math.min(discountAmount, subtotal);
    const totalPrice = subtotal - discountAmount;
    // M-1: setting or changing the discount spec on an edit is audited (a
    // quantity-only edit that keeps the same spec is not a new discount).
    const discSpecChanged =
      (newDiscType ?? null) !== ((sale.discountType as DiscountType | null) ?? null) ||
      toPiasters(newDiscVal ?? 0) !== toPiasters(sale.discountValue ?? 0);
    if (discSpecChanged) {
      const row = discountException(authority, {
        scope: "line",
        productId: sale.productId,
        base: subtotal,
        amount: discountAmount,
        discountType: newDiscType ?? null,
        discountValue: newDiscVal ?? null,
        extra: {
          previousDiscountType: sale.discountType ?? null,
          previousDiscountValue: sale.discountValue != null ? Number(sale.discountValue) : null,
          previousDiscountAmount: sale.discountAmount != null ? Number(sale.discountAmount) : 0,
          previousTotal: Number(sale.totalPrice),
        },
      });
      if (row) exceptions.push(row);
    }

    if (newQty !== oldQty) {
      // Locked: nextStock is computed from this read (audit 2026-12, B1).
      const [p] = await tx
        .select({ quantity: products.quantity })
        .from(products)
        .where(and(eq(products.tenantId, tenantId), eq(products.id, sale.productId)))
        .limit(1)
        .for("update");
      if (p) {
        const stockDelta = oldQty - newQty;
        // SEC-06: raising the quantity past the shelf used to floor at 0
        // silently — an unaudited oversell. It now needs `oversell`.
        if (stockDelta < 0 && p.quantity + stockDelta < 0) {
          if (!authority.oversell) {
            throw new DomainError("INSUFFICIENT_STOCK", 400, {
              productId: sale.productId,
              productName: sale.productName,
              requested: -stockDelta,
              available: p.quantity,
            });
          }
          exceptions.push({
            kind: "oversell",
            productId: sale.productId,
            originalValue: String(p.quantity),
            overriddenValue: String(-stockDelta),
          });
        }
        const nextStock = Math.max(0, p.quantity + stockDelta);
        await tx
          .update(products)
          .set({ quantity: nextStock, updatedAt: new Date() })
          .where(
            and(eq(products.tenantId, tenantId), eq(products.id, sale.productId)),
          );
      }
    }

    // amount_paid honours the CHECK constraint (amount_paid <= total_price):
    //   - Fully paid sale → keep "fully paid" status, adjust amount_paid
    //     down to the new total (the customer effectively got a discount).
    //   - Partially paid + new total >= old amount_paid → leave amount_paid
    //     as-is (customer still owes the remainder).
    //   - Partially paid + new total <  old amount_paid → clamp to new
    //     total (customer overpaid; treated as paid in full).
    // Without this rebalance, lowering total_price below amount_paid would
    // violate sales_amount_paid_lte_total and the whole UPDATE fails.
    const oldPaid = Number(sale.amountPaid ?? 0);
    const oldTotal = Number(sale.totalPrice);
    let newAmountPaid = oldPaid;
    let newIsPaid = sale.isPaid;
    let newPaidAt = sale.paidAt;
    let newPartialPaidAt = sale.partialPaidAt;
    if (oldPaid >= oldTotal) {
      // Was fully paid — keep it fully paid at the new total.
      newAmountPaid = totalPrice;
      newIsPaid = true;
      newPaidAt = sale.paidAt ?? new Date();
      newPartialPaidAt = null;
    } else if (oldPaid > totalPrice) {
      // New total dropped below old amount_paid → treat as fully paid at
      // the new lower total (effectively a discount applied retroactively).
      newAmountPaid = totalPrice;
      newIsPaid = true;
      newPaidAt = new Date();
      newPartialPaidAt = null;
    }

    const set: Record<string, unknown> = {
      quantitySold: newQty,
      pricePerUnit: String(newPrice),
      subtotal: String(subtotal),
      discountType: newDiscType ?? null,
      discountValue: newDiscVal != null ? String(newDiscVal) : null,
      discountAmount: discountAmount > 0 ? String(discountAmount) : null,
      totalPrice: String(totalPrice),
      amountPaid: String(newAmountPaid),
      isPaid: newIsPaid,
      paidAt: newPaidAt,
      partialPaidAt: newPartialPaidAt,
    };
    if (patch.note !== undefined) set.note = patch.note || null;
    if (patch.saleDate) set.saleDate = patch.saleDate;

    await tx
      .update(sales)
      .set(set)
      .where(and(eq(sales.tenantId, tenantId), eq(sales.id, saleId)));
    // A pending pure-transfer part follows the new invoice total
    // (`amount_changed`); anything else is flagged `total_changed`.
    await onSaleUpdated(tx, tenantId, saleId, sale.totalPrice);
    await recordSaleExceptions(
      tx,
      {
        tenantId,
        branchId: actor?.branchId ?? sale.branchId ?? null,
        actorUserId: actor?.actorUserId ?? null,
        source: "sale_edit",
        invoiceId: sale.invoiceId ?? null,
        saleId,
        reason: actor?.exceptionReason ?? null,
      },
      exceptions,
    );
  });
  await bustInsightsCache(tenantId);
}

export async function voidSale(tenantId: string, saleId: string): Promise<void> {
  await withTenant(tenantId, async (tx) => {
    const [found] = await tx
      .select({ id: sales.id })
      .from(sales)
      .where(and(eq(sales.tenantId, tenantId), eq(sales.id, saleId)))
      .limit(1);
    if (!found) throw new Error("البيع غير موجود");
    const invoiceIds = await lockCollectionsForSales(tx, tenantId, [saleId]);
    // L-C6 (second review): lock the line (parts → line, the order returns
    // and edits use) so a concurrent return cannot change what is restocked.
    const [sale] = await tx
      .select()
      .from(sales)
      .where(and(eq(sales.tenantId, tenantId), eq(sales.id, saleId)))
      .limit(1)
      .for("update");
    if (!sale) throw new Error("البيع غير موجود");

    // Give back what is still out: sold − already returned. A sale with no
    // return restocks everything and a fully returned one restocks nothing,
    // exactly as before; a PARTIALLY returned sale (is_returned is set on
    // any return) used to restock nothing and lose the unreturned units.
    const outstanding = sale.isReturned
      ? Math.max(0, sale.quantitySold - (sale.returnedQuantity ?? sale.quantitySold))
      : sale.quantitySold;
    if (outstanding > 0) {
      await tx
        .update(products)
        .set({
          quantity: sql`${products.quantity} + ${outstanding}`,
          updatedAt: new Date(),
        })
        .where(
          and(eq(products.tenantId, tenantId), eq(products.id, sale.productId)),
        );
    }

    await tx
      .delete(sales)
      .where(and(eq(sales.tenantId, tenantId), eq(sales.id, saleId)));
    // Last line gone → the invoice's sale parts become `void` (credits
    // released); lines left → `total_changed`. Settlements are untouched.
    await onSaleLinesDeleted(tx, tenantId, invoiceIds);
  });
  await bustInsightsCache(tenantId);
}

/** Marks one sale paid; false when no row matched (the route answers 404). */
export async function markSalePaid(tenantId: string, saleId: string): Promise<boolean> {
  return withTenant(tenantId, async (tx) => {
    // Bring amount_paid up to total_price so the receivables aggregator
    // agrees with the is_paid flag. Without this, "mark paid" leaves an
    // amount_paid=0 row that the customer page still flags as owed.
    const rows = (await tx.execute(sql`
      UPDATE sales
         SET is_paid           = true,
             paid_at           = now(),
             amount_paid       = CAST(total_price AS numeric(14,2)),
             partial_paid_at   = NULL
       WHERE tenant_id = ${tenantId}
         AND id        = ${saleId}
      RETURNING id
    `)) as unknown as Array<{ id: string }>;
    return rows.length > 0;
  });
}

/**
 * Marks every sale on one invoice paid; false when the invoice id matched no
 * row (the route answers 404 — before, an unknown id was a silent 200).
 */
export async function markInvoicePaid(
  tenantId: string,
  invoiceId: string,
): Promise<boolean> {
  return withTenant(tenantId, async (tx) => {
    const rows = (await tx.execute(sql`
      UPDATE sales
         SET is_paid           = true,
             paid_at           = now(),
             amount_paid       = CAST(total_price AS numeric(14,2)),
             partial_paid_at   = NULL
       WHERE tenant_id  = ${tenantId}
         AND invoice_id = ${invoiceId}
      RETURNING id
    `)) as unknown as Array<{ id: string }>;
    return rows.length > 0;
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Customer settlements — record a later payment against a customer's
// outstanding balance. Applies the amount oldest-first across unpaid sales
// (or restricted to `invoiceIds` when the caller hand-picks invoices).
// Returns a summary the caller can drop into a toast / activity log.
// ─────────────────────────────────────────────────────────────────────────────

/** `wallet` = mobile-wallet transfer (03 §B.1). instapay / wallet settlements
 *  create a pending `settlement` collection when the feature is on (05 §4.8). */
export type SettlementMethod = "cash" | "instapay" | "wallet" | "card";

export interface SettleCustomerPaymentInput {
  /** Customer matching key — canonicalised E.164 phone (the same key the
   *  customer aggregator uses). At least one unpaid sale must carry this
   *  phone or the call returns NOTHING_TO_SETTLE. */
  customerPhone: string;
  /** Amount the customer just paid. Must be > 0. */
  amount: number;
  /** How they paid. Cash settlements stamp the active cash shift so the
   *  Z-report sees the receipt the next time the cashier closes out. */
  method: SettlementMethod;
  /** Optional restriction: settle only these invoices. If omitted we apply
   *  the amount across all unpaid invoices oldest-first. */
  invoiceIds?: string[];
  /** Cashier / owner recording the settlement — required for cash-shift
   *  stamping and activity logging. */
  recordedByUserId: string;
  /** Branch context — used to locate the active cash shift for the cash
   *  movement record. */
  branchId: string;
  /** Digital settlements (05 §4.8): where the transfer landed and the payer
   *  hints. Ignored for cash / card. Never required ("book and flag"). */
  collection?: {
    accountId?: string;
    payerPhoneLast4?: string;
    payerReference?: string;
  };
}

export interface SettleCustomerPaymentResult {
  /** Sum actually applied across the unpaid sales. Equals `input.amount`
   *  unless the customer's outstanding balance was lower (we never
   *  over-credit; the leftover is returned in `overpay`). */
  appliedAmount: number;
  /** Amount the caller offered that we couldn't apply because the
   *  customer's balance ran out. UI should surface this back to the
   *  cashier so they know whether to bank it as customer credit or
   *  refund it. */
  overpay: number;
  /** Number of distinct invoices that are now fully settled by this
   *  payment. Drives the "settled X invoices" toast copy. */
  fullySettledInvoices: number;
  /** The customer's remaining outstanding balance AFTER this payment. */
  newBalance: number;
  /** Digital settlements: the pending `settlement` collection, else null. */
  collectionId: string | null;
  collectionStatus: "pending" | null;
}

export class SettlementError extends Error {
  constructor(
    public code:
      | "INVALID_AMOUNT"
      | "INVALID_METHOD"
      | "NOTHING_TO_SETTLE"
      | "PHONE_REQUIRED",
    public httpStatus: number,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "SettlementError";
  }
}

export async function settleCustomerPayment(
  tenantId: string,
  input: SettleCustomerPaymentInput,
): Promise<SettleCustomerPaymentResult> {
  if (!input.customerPhone.trim()) {
    throw new SettlementError("PHONE_REQUIRED", 400, "Customer phone required");
  }
  const requested = Number(input.amount);
  if (!Number.isFinite(requested) || requested <= 0) {
    throw new SettlementError("INVALID_AMOUNT", 400, "Amount must be positive");
  }
  if (
    input.method !== "cash" &&
    input.method !== "instapay" &&
    input.method !== "wallet" &&
    input.method !== "card"
  ) {
    throw new SettlementError("INVALID_METHOD", 400);
  }

  const result = await withTenant(tenantId, async (tx) => {
    // Fetch unpaid sales for this customer oldest-first, LOCKED until
    // commit. amount_paid is written as an absolute value computed from
    // this read, so without the lock two payments recorded at the same
    // moment both read the old amount: every sale_payments row survives but
    // amount_paid moves once, and a debt can be over-credited (audit
    // 2026-12: 10 × 50 moved the balance by 50; 5 × 200 on a 300 debt
    // applied 1,000). A waiting payment re-reads the row after the first
    // commits and drops lines that became fully paid. The ORDER BY gives
    // every settlement the same lock order.
    const unpaidRows = (await tx.execute(sql`
      SELECT id,
             invoice_id,
             ${netTotalSql()} AS total_price,
             amount_paid,
             sale_date
        FROM sales
       WHERE tenant_id      = ${tenantId}
         AND customer_phone = ${input.customerPhone}
         AND ${hasKeptSql()}
         AND is_paid        = false
         ${
           input.invoiceIds && input.invoiceIds.length > 0
             ? sql`AND invoice_id IN (${sql.join(
                 input.invoiceIds.map((id) => sql`${id}`),
                 sql`, `,
               )})`
             : sql``
         }
       ORDER BY sale_date ASC, id ASC
         FOR UPDATE
    `)) as unknown as Array<{
      id: string;
      invoice_id: string | null;
      total_price: string;
      amount_paid: string;
      sale_date: Date;
    }>;

    if (unpaidRows.length === 0) {
      throw new SettlementError(
        "NOTHING_TO_SETTLE",
        409,
        "No unpaid sales for this customer",
      );
    }

    let remaining = requested;
    const fullySettledInvoices = new Set<string>();
    // Digital collections: the rows this settlement writes, so a pending
    // `settlement` collection can point at them (and void them on reject).
    const paymentIds: string[] = [];
    const touchedSaleIds: string[] = [];
    const touchedInvoiceIds = new Set<string>();
    const now = new Date();
    // ISO-string form for SQL param binding. Drizzle's raw `sql` template
    // serializes JS Date via Date.prototype.toString() (e.g. "Thu Jun 11
    // 2026 06:10:03 GMT+0300"), which Postgres can't parse as a
    // timestamptz. The ISO form goes through cleanly.
    const nowIso = now.toISOString();

    for (const row of unpaidRows) {
      if (remaining <= 0) break;
      const lineTotal = Number(row.total_price);
      const lineAlreadyPaid = Number(row.amount_paid);
      const lineOwed = Math.max(0, lineTotal - lineAlreadyPaid);
      if (lineOwed <= 0) continue;
      // Cents, not floats: 230 split over lines like 101.61 + 54.20 + …
      // drifted to 0.0000000001 short and left the last line "unpaid".
      const apply = round2(Math.min(remaining, lineOwed));
      const newPaid = round2(lineAlreadyPaid + apply);
      const fullyPaid = newPaid >= lineTotal - 0.004;
      remaining = round2(remaining - apply);
      if (fullyPaid && row.invoice_id) {
        fullySettledInvoices.add(row.invoice_id);
      }
      await tx.execute(sql`
        UPDATE sales
           SET amount_paid     = ${String(newPaid)}::numeric(14,2),
               is_paid         = ${fullyPaid},
               paid_at         = CASE WHEN ${fullyPaid} THEN ${nowIso}::timestamptz ELSE paid_at END,
               partial_paid_at = CASE WHEN ${fullyPaid} THEN NULL ELSE ${nowIso}::timestamptz END
         WHERE tenant_id = ${tenantId}
           AND id        = ${row.id}
      `);
      // Persist the individual event so the customer detail page can
      // render a real timeline (vs. just the latest partial_paid_at).
      const [payment] = await tx
        .insert(salePayments)
        .values({
          tenantId,
          saleId: row.id,
          amount: String(apply),
          method: input.method,
          recordedAt: now,
          recordedByUserId: input.recordedByUserId,
        })
        .returning({ id: salePayments.id });
      paymentIds.push(payment!.id);
      touchedSaleIds.push(row.id);
      if (row.invoice_id) touchedInvoiceIds.add(row.invoice_id);
    }

    const applied = requested - remaining;
    const overpay = remaining;

    // Digital settlement (05 §4.8): the debt drops now (as today) and one
    // pending `settlement` collection records the transfer to be verified.
    // Settlement parts never write sales.collection_status.
    let settlementCollection: { id: string; accountLabel: string | null } | null = null;
    if (
      isDigitalMethod(input.method) &&
      applied > 0 &&
      (await resolveCollectionsFeatures(tenantId, input.branchId, tx)).collections
    ) {
      settlementCollection = await createSettlementCollection(tx, {
        tenantId,
        branchId: input.branchId,
        method: input.method,
        amount: applied,
        invoiceId: touchedInvoiceIds.size === 1 ? [...touchedInvoiceIds][0]! : null,
        anchorSaleId: touchedSaleIds[0] ?? null,
        customerPhone: input.customerPhone,
        accountId: input.collection?.accountId ?? null,
        payerPhoneLast4: input.collection?.payerPhoneLast4 ?? null,
        payerReference: input.collection?.payerReference ?? null,
        recordedByUserId: input.recordedByUserId,
        paymentIds,
      });
    }

    // New balance for this customer = sum of remaining unpaid balance.
    const [{ owed }] = (await tx.execute(sql`
      SELECT COALESCE(
               SUM(CAST(total_price AS numeric(14,2)) - amount_paid),
               0
             )::text AS owed
        FROM sales
       WHERE tenant_id      = ${tenantId}
         AND customer_phone = ${input.customerPhone}
         AND is_returned    = false
         AND is_paid        = false
    `)) as unknown as Array<{ owed: string }>;

    // Grab a customer name for the fanout payload. The sales table stores
    // it per-row so we just take the newest non-null one.
    const nameRows = (await tx.execute(sql`
      SELECT customer_name
        FROM sales
       WHERE tenant_id      = ${tenantId}
         AND customer_phone = ${input.customerPhone}
         AND customer_name IS NOT NULL
       ORDER BY sale_date DESC
       LIMIT 1
    `)) as unknown as Array<{ customer_name: string | null }>;

    return {
      appliedAmount: applied,
      overpay,
      fullySettledInvoices: fullySettledInvoices.size,
      newBalance: Number(owed),
      customerName: nameRows[0]?.customer_name ?? null,
      settlementCollection,
      settledInvoiceId: touchedInvoiceIds.size === 1 ? [...touchedInvoiceIds][0]! : null,
    };
  });

  await bustInsightsCache(tenantId);

  if (result.settlementCollection) {
    const branchName = await resolveBranchName(tenantId, input.branchId);
    void fanoutEvent(tenantId, input.branchId, "collection.pending", {
      invoiceId: result.settledInvoiceId,
      sourceType: "settlement",
      method: input.method === "wallet" ? "wallet" : "instapay",
      amountEgp: result.appliedAmount,
      partsCount: 1,
      accountLabel: result.settlementCollection.accountLabel,
      customerName: result.customerName,
      branchName: branchName ?? "",
      link: "/collections?status=pending",
      actorUserId: input.recordedByUserId,
    });
  }

  // Only fanout when at least one invoice went from partially- to fully-paid
  // — this is the moment the owner cares about ("customer cleared their tab").
  if (result.fullySettledInvoices > 0) {
    void fanoutEvent(tenantId, input.branchId, "payment.deferred_settled", {
      customerName: result.customerName ?? input.customerPhone,
      amountEgp: result.appliedAmount,
      invoicesSettled: result.fullySettledInvoices,
      newBalanceEgp: result.newBalance,
      link: "/customers",
      actorUserId: input.recordedByUserId,
    });
  }

  return {
    appliedAmount: result.appliedAmount,
    overpay: result.overpay,
    fullySettledInvoices: result.fullySettledInvoices,
    newBalance: result.newBalance,
    collectionId: result.settlementCollection?.id ?? null,
    collectionStatus: result.settlementCollection ? "pending" : null,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Returns
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The most recently sold distinct products (newest first), with the same
 * scope and cutoff as listSales — what the mobile POS "recent products" strip
 * derived from a full 60-day sales download (audit 2026-12, M1). Returned
 * lines count, exactly as they did in that loop.
 */
export async function listRecentlySoldProductIds(
  tenantId: string,
  branchId: string | null | undefined,
  since: Date | undefined,
  limit: number,
): Promise<{ productId: string; lastSoldAt: Date }[]> {
  return withTenant(tenantId, async (tx) => {
    const filters = [eq(sales.tenantId, tenantId)];
    if (branchId) filters.push(eq(sales.branchId, branchId));
    if (since) filters.push(gte(sales.saleDate, since));
    const rows = await tx
      .select({ productId: sales.productId, lastSoldAt: sql<Date>`max(${sales.saleDate})` })
      .from(sales)
      .where(and(...filters))
      .groupBy(sales.productId)
      .orderBy(desc(sql`max(${sales.saleDate})`))
      .limit(limit);
    return rows.map((r) => ({ productId: r.productId, lastSoldAt: new Date(r.lastSoldAt) }));
  });
}

export async function listReturns(
  tenantId: string,
  /** When set, restrict to returns whose parent sale was rung up at that
   *  branch. Null = every branch. */
  branchId?: string | null,
  /** Optional cutoff. When set, only returns with `returnDate >= since`
   *  are returned. */
  since?: Date,
  /** Optional inclusive upper bound at ms precision, for a date range. */
  until?: Date,
): Promise<Return[]> {
  return withTenant(tenantId, async (tx) => {
    if (branchId) {
      // Join sales so we can filter on the parent sale's branch.
      const f = [
        eq(returnsTable.tenantId, tenantId),
        eq(sales.branchId, branchId),
      ];
      if (since) f.push(gte(returnsTable.returnDate, since));
      if (until) f.push(lt(returnsTable.returnDate, new Date(until.getTime() + 1)));
      const rows = await tx
        .select({ r: returnsTable })
        .from(returnsTable)
        .innerJoin(sales, eq(sales.id, returnsTable.saleId))
        .where(and(...f))
        .orderBy(desc(returnsTable.returnDate));
      return rows.map((row) => rowToReturn(row.r));
    }
    const f = [eq(returnsTable.tenantId, tenantId)];
    if (since) f.push(gte(returnsTable.returnDate, since));
    if (until) f.push(lt(returnsTable.returnDate, new Date(until.getTime() + 1)));
    const rows = await tx
      .select()
      .from(returnsTable)
      .where(and(...f))
      .orderBy(desc(returnsTable.returnDate));
    return rows.map(rowToReturn);
  });
}

/**
 * Invoice number and unit price of the sale lines behind a set of returns —
 * the two fields the mobile returns list used to join from a 90-day-wider
 * /api/sales download (audit 2026-12 follow-up, M2). Same conversions as
 * rowToSale (invoiceId null → absent, pricePerUnit → Number). Tenant-scoped.
 */
export async function listSaleRefs(
  tenantId: string,
  saleIds: string[],
): Promise<Map<string, { invoiceId?: string; pricePerUnit: number }>> {
  const out = new Map<string, { invoiceId?: string; pricePerUnit: number }>();
  const ids = Array.from(new Set(saleIds));
  if (ids.length === 0) return out;
  return withTenant(tenantId, async (tx) => {
    for (let i = 0; i < ids.length; i += 5000) {
      const rows = await tx
        .select({ id: sales.id, invoiceId: sales.invoiceId, pricePerUnit: sales.pricePerUnit })
        .from(sales)
        .where(and(eq(sales.tenantId, tenantId), inArray(sales.id, ids.slice(i, i + 5000))));
      for (const r of rows) {
        out.set(r.id, { invoiceId: r.invoiceId ?? undefined, pricePerUnit: Number(r.pricePerUnit) });
      }
    }
    return out;
  });
}

export interface RecordReturnInput {
  saleId: string;
  productId: string;
  returnedQuantity: number;
  reason: string;
}

type Tx = Parameters<Parameters<typeof withTenant>[1]>[0];

/** One sale line's return inside a caller's transaction. The caller must
 *  already hold the collections lock for the line's sale (05 §4.9: parts
 *  before lines), which is why both entry points below take it first. */
async function recordReturnTx(
  tx: Tx,
  tenantId: string,
  input: RecordReturnInput,
): Promise<{ returnId: string; refundAmount: number }> {
  // Lock every line of the invoice first, in id order: the payment
  // rebalance below rewrites them, and two returns on one invoice must take
  // the locks in the same order.
  const [head] = await tx
    .select({ invoiceId: sales.invoiceId })
    .from(sales)
    .where(and(eq(sales.tenantId, tenantId), eq(sales.id, input.saleId)))
    .limit(1);
  if (head?.invoiceId) {
    await tx
      .select({ id: sales.id })
      .from(sales)
      .where(and(eq(sales.tenantId, tenantId), eq(sales.invoiceId, head.invoiceId)))
      .orderBy(sales.id)
      .for("update");
  }
  // FOR UPDATE: two returns against the same line serialise here, so the
  // second one sums the first one's row below instead of racing past the
  // cap.
  const [sale] = await tx
    .select()
    .from(sales)
    .where(and(eq(sales.tenantId, tenantId), eq(sales.id, input.saleId)))
    .limit(1)
    .for("update");
  if (!sale) throw new Error("البيع غير موجود");
  // SEC-12: the product comes from the sale line, never from the request.
  // A body naming another product used to restock THAT product (any SKU in
  // the tenant) against this line's quantity.
  if (input.productId !== sale.productId) {
    throw new DomainError("RETURN_PRODUCT_MISMATCH", 400, {
      lineId: sale.id,
      productId: sale.productId,
    });
  }
  const productId = sale.productId;

  // Cap: a line can give back at most what it sold, less what earlier
  // returns already took back (doc 14 R25 — the route used to credit any
  // quantity, 99 against a sale of 1 included). The returns rows are the
  // ledger; `sales.returned_quantity` is kept as their running total below.
  const [agg] = await tx
    .select({
      total: sql<number>`coalesce(sum(${returnsTable.returnedQuantity}), 0)::int`,
    })
    .from(returnsTable)
    .where(
      and(
        eq(returnsTable.tenantId, tenantId),
        eq(returnsTable.saleId, input.saleId),
      ),
    );
  const alreadyReturned = Number(agg?.total ?? 0);
  const maxQty = Math.max(0, sale.quantitySold - alreadyReturned);
  if (input.returnedQuantity > maxQty) {
    throw new DomainError("RETURN_EXCEEDS_SOLD", 400, {
      lineId: input.saleId,
      maxQty,
    });
  }

  // Re-credit the product's qty directly — multi-store products always
  // live at one branch so there's no ambiguity. allowNegative=true on the
  // off chance the qty went stale via concurrent writes.
  await adjustProductStock(
    tx,
    tenantId,
    productId,
    input.returnedQuantity,
    { allowNegative: true },
  );

  await tx
    .update(sales)
    .set({
      isReturned: true,
      returnedAt: new Date(),
      returnedQuantity: alreadyReturned + input.returnedQuantity,
    })
    .where(and(eq(sales.tenantId, tenantId), eq(sales.id, input.saleId)));

  const [created] = await tx
    .insert(returnsTable)
    .values({
      tenantId,
      saleId: input.saleId,
      productId,
      productName: sale.productName,
      returnedQuantity: input.returnedQuantity,
      reason: input.reason || null,
    })
    .returning({ id: returnsTable.id });

  await tx.insert(productHistory).values({
    tenantId,
    productId,
    productName: sale.productName,
    type: "returned",
    delta: input.returnedQuantity,
    note: input.reason || null,
  });

  // Flag `returned` on the invoice's live transfer parts; no money change
  // (refunds are the owner's outgoing transfers, 03 §C.4).
  await onSaleReturned(tx, tenantId, input.saleId, created.id, input.returnedQuantity);

  const refundAmount = await rebalanceInvoicePayments(tx, tenantId, sale.invoiceId ?? null, sale.id);
  return { returnId: created.id, refundAmount };
}

/**
 * After a return, keep the invoice's payments where they belong (owner
 * report 2026-12-19). Money paid against returned pieces first covers what
 * the customer still owes for the pieces they kept on the same invoice; only
 * what is left over is refunded. Each line ends with amount_paid ≤ its kept
 * value and is_paid recomputed, so every receivables reader (statement,
 * settlement, mark-all-paid, reports) can use `net − amount_paid` per line.
 * Returns the refund due to the customer (0 when nothing was overpaid).
 */
async function rebalanceInvoicePayments(
  tx: Tx,
  tenantId: string,
  invoiceId: string | null,
  saleId: string,
): Promise<number> {
  const rows = await tx
    .select({
      id: sales.id,
      totalPrice: sales.totalPrice,
      quantitySold: sales.quantitySold,
      isReturned: sales.isReturned,
      returnedQuantity: sales.returnedQuantity,
      amountPaid: sales.amountPaid,
      isPaid: sales.isPaid,
    })
    .from(sales)
    .where(
      and(
        eq(sales.tenantId, tenantId),
        invoiceId ? eq(sales.invoiceId, invoiceId) : eq(sales.id, saleId),
      ),
    )
    .orderBy(sales.saleDate, sales.id);
  const lines = rows.map((r) => {
    // amount_paid is authoritative (migration 0037 backfilled it). Do NOT
    // read is_paid as "paid in full": a fully returned line is is_paid with
    // amount_paid 0, and a second return in the same batch would count its
    // whole price as paid.
    const paid = Number(r.amountPaid ?? 0);
    return { id: r.id, net: netLineTotal(r), paid, oldPaid: paid, oldIsPaid: r.isPaid };
  });
  const totalPaid = round2(lines.reduce((a, l) => a + l.paid, 0));
  const totalNet = round2(lines.reduce((a, l) => a + l.net, 0));
  const keep = Math.min(totalPaid, totalNet);
  const next = lines.map((l) => Math.min(l.paid, l.net));
  let pool = round2(keep - next.reduce((a, n) => a + n, 0));
  for (let i = 0; i < lines.length && pool > 0.004; i++) {
    const room = round2(lines[i]!.net - next[i]!);
    if (room <= 0) continue;
    const add = Math.min(room, pool);
    next[i] = round2(next[i]! + add);
    pool = round2(pool - add);
  }
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const paid = round2(next[i]!);
    const isPaid = paid >= l.net - 0.004;
    if (Math.abs(paid - l.oldPaid) < 0.005 && isPaid === l.oldIsPaid) continue;
    await tx
      .update(sales)
      .set({ amountPaid: String(paid), isPaid })
      .where(and(eq(sales.tenantId, tenantId), eq(sales.id, l.id)));
  }
  return round2(totalPaid - keep);
}

export async function recordReturn(
  tenantId: string,
  input: RecordReturnInput,
): Promise<{ returnId: string; refundAmount: number }> {
  const result = await withTenant(tenantId, async (tx) => {
    // Digital collections: parts before lines (05 §4.9 lock order).
    await lockCollectionsForSales(tx, tenantId, [input.saleId]);
    return recordReturnTx(tx, tenantId, input);
  });
  await bustInsightsCache(tenantId);
  return result;
}

/**
 * Several lines of one invoice returned together ("return these items" /
 * "return the whole invoice") — all or nothing, in ONE transaction: every
 * line is capped at sold − already returned, and if any line fails the whole
 * return rolls back, so stock never ends up half re-credited.
 */
export async function recordReturns(
  tenantId: string,
  items: { saleId: string; productId: string; returnedQuantity: number }[],
  reason: string,
): Promise<{ returnIds: string[]; refundAmount: number }> {
  const result = await withTenant(tenantId, async (tx) => {
    // Parts before lines, for every sale in the batch, once (05 §4.9).
    await lockCollectionsForSales(tx, tenantId, [...new Set(items.map((i) => i.saleId))]);
    const returnIds: string[] = [];
    let refundAmount = 0;
    // Stable order so two concurrent batches lock lines in the same order.
    for (const item of [...items].sort((a, b) => a.saleId.localeCompare(b.saleId))) {
      const r = await recordReturnTx(tx, tenantId, { ...item, reason });
      returnIds.push(r.returnId);
      refundAmount = round2(refundAmount + r.refundAmount);
    }
    return { returnIds, refundAmount };
  });
  await bustInsightsCache(tenantId);
  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// Expenses — moved to lib/repo/expenses.ts in the Phase 2 god-module split.
// Re-exported here so the existing 50+ call-sites that import from
// "@/lib/repo/operations" keep working. New code should import directly
// from "@/lib/repo/expenses".
// ─────────────────────────────────────────────────────────────────────────────
export {
  materializeDueRecurringExpenses,
  listExpenses,
  addExpense,
  deleteExpense,
} from "@/lib/repo/expenses";
export type { AddExpenseInput } from "@/lib/repo/expenses";

// ─────────────────────────────────────────────────────────────────────────────
// Bulk delete sales (used by sales page)
// ─────────────────────────────────────────────────────────────────────────────

export async function bulkDeleteSales(
  tenantId: string,
  saleIds: string[],
): Promise<void> {
  if (saleIds.length === 0) return;
  await withTenant(tenantId, async (tx) => {
    const invoiceIds = await lockCollectionsForSales(tx, tenantId, saleIds);
    // Refund stock for non-returned sales before delete.
    const rows = await tx
      .select({
        id: sales.id,
        productId: sales.productId,
        quantitySold: sales.quantitySold,
        isReturned: sales.isReturned,
        returnedQuantity: sales.returnedQuantity,
      })
      .from(sales)
      .where(and(eq(sales.tenantId, tenantId), inArray(sales.id, saleIds)))
      .orderBy(sales.id)
      .for("update");

    for (const r of rows) {
      // L-C6: same rule as voidSale — restock sold − already returned.
      const outstanding = r.isReturned
        ? Math.max(0, r.quantitySold - (r.returnedQuantity ?? r.quantitySold))
        : r.quantitySold;
      if (outstanding > 0) {
        await tx
          .update(products)
          .set({
            quantity: sql`${products.quantity} + ${outstanding}`,
            updatedAt: new Date(),
          })
          .where(
            and(eq(products.tenantId, tenantId), eq(products.id, r.productId)),
          );
      }
    }

    await tx
      .delete(sales)
      .where(and(eq(sales.tenantId, tenantId), inArray(sales.id, saleIds)));
    await onSaleLinesDeleted(tx, tenantId, invoiceIds);
  });
  await bustInsightsCache(tenantId);
}
