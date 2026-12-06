// Client-side wrappers around the sales API.
// Same function names the legacy firestore.ts exposed so callers swap
// import path only.
import { apiErrorFromResponse } from "@/lib/forms/api-error";
import type { CustomerAggregate } from "@/lib/customers";
import {
  aggregateFromWire,
  type CustomerAggregateWire,
  type CustomerSaleRecord,
  type CustomerSuggestion,
} from "@/lib/customer-page-model";

import type { Sale, DiscountType, PaymentMethod } from "@/lib/types";
import type {
  DayCompare,
  DayCompareBounds,
  HourBucket,
  SalesHistoryFilters,
  SalesKpis,
  TopProduct,
} from "@/lib/sales/history-model";

export interface SaleExtras {
  customerName?: string;
  customerPhone?: string;
  paymentMethod?: PaymentMethod;
}

export interface CartSaleLineInput {
  productId: string;
  quantity: number;
  pricePerUnit: number;
  lineDiscountType?: DiscountType;
  lineDiscountValue?: number;
}

export interface CartSaleResult {
  invoiceId: string;
  saleIds: string[];
}

interface SaleApiRow
  extends Omit<Sale, "saleDate" | "returnedAt" | "paidAt" | "partialPaidAt"> {
  saleDate: string;
  returnedAt?: string;
  paidAt?: string;
  partialPaidAt?: string;
}

function reviveSale(s: SaleApiRow): Sale {
  return {
    ...s,
    saleDate: new Date(s.saleDate),
    returnedAt: s.returnedAt ? new Date(s.returnedAt) : undefined,
    paidAt: s.paidAt ? new Date(s.paidAt) : undefined,
    partialPaidAt: s.partialPaidAt ? new Date(s.partialPaidAt) : undefined,
  };
}

async function jsonFetch<T = unknown>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    cache: "no-store",
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  // VALIDATION_ERROR / INVALID_JSON → the server's localised `message`;
  // legacy bodies → their `error` (unchanged). `fields` ride on the error.
  if (!res.ok) throw await apiErrorFromResponse(res);
  return res.status === 204 ? (null as T) : res.json();
}

export async function listSales(opts?: {
  /** When true, bypass the server-side 60-day default (full history).
   *  Use sparingly — pages backed by this should expect heavier payloads. */
  all?: boolean;
  /** Custom cutoff in days. Server clamps to [1, 730]. */
  days?: number;
  /** Inclusive range (both required); wins over all/days. */
  from?: Date;
  to?: Date;
}): Promise<Sale[]> {
  const qs = new URLSearchParams();
  if (opts?.from && opts?.to) {
    qs.set("from", opts.from.toISOString());
    qs.set("to", opts.to.toISOString());
  } else if (opts?.all) qs.set("all", "1");
  else if (opts?.days) qs.set("days", String(opts.days));
  const url = qs.toString() ? `/api/sales?${qs}` : "/api/sales";
  const json = await jsonFetch<{ data: SaleApiRow[] }>(url);
  return json.data.map(reviveSale);
}

/** Customer summaries computed on the server (audit 2026-12 follow-up). */
export async function getCustomerSummaries(): Promise<{
  customers: CustomerAggregate[];
  suggestions: CustomerSuggestion[];
  salesWithCustomer: number;
  totalActiveSales: number;
  latestSale: CustomerSaleRecord | null;
}> {
  const json = await jsonFetch<{
    data: {
      customers: CustomerAggregateWire[];
      suggestions: CustomerSuggestion[];
      salesWithCustomer: number;
      totalActiveSales: number;
      latestSale: (Omit<CustomerSaleRecord, "saleDate"> & { saleDate: string }) | null;
    };
  }>("/api/customers/records?view=summary");
  const d = json.data;
  return {
    customers: d.customers.map(aggregateFromWire),
    suggestions: d.suggestions,
    salesWithCustomer: d.salesWithCustomer,
    totalActiveSales: d.totalActiveSales,
    latestSale: d.latestSale ? { ...d.latestSale, saleDate: new Date(d.latestSale.saleDate) } : null,
  };
}

/** One customer's lines (customerKeyOf), newest first. */
export async function getCustomerLines(key: string): Promise<CustomerSaleRecord[]> {
  const json = await jsonFetch<{ data: (Omit<CustomerSaleRecord, "saleDate"> & { saleDate: string })[] }>(
    `/api/customers/records?key=${encodeURIComponent(key)}`,
  );
  return json.data.map((r) => ({ ...r, saleDate: new Date(r.saleDate) }));
}

export async function getSaleById(saleId: string): Promise<Sale | null> {
  try {
    const json = await jsonFetch<{ data: SaleApiRow }>(`/api/sales/${saleId}`);
    return reviveSale(json.data);
  } catch {
    return null;
  }
}

export async function recordSale(
  productId: string,
  quantitySold: number,
  pricePerUnit: number,
  note?: string,
  discountType?: DiscountType,
  discountValue?: number,
  customDate?: Date,
  invoiceId?: string,
  extras?: SaleExtras,
): Promise<string> {
  const res = await jsonFetch<{ saleId: string }>("/api/sales", {
    method: "POST",
    body: JSON.stringify({
      productId,
      quantitySold,
      pricePerUnit,
      note,
      discountType,
      discountValue,
      customDate: customDate?.toISOString(),
      invoiceId,
      ...extras,
    }),
  });
  return res.saleId;
}

export async function recordCartSale(
  lines: CartSaleLineInput[],
  options: {
    note?: string;
    orderDiscountType?: DiscountType;
    orderDiscountValue?: number;
    customDate?: Date;
    customerName?: string;
    customerPhone?: string;
    paymentMethod?: PaymentMethod;
  } = {},
): Promise<CartSaleResult> {
  return jsonFetch<CartSaleResult>("/api/sales/cart", {
    method: "POST",
    body: JSON.stringify({
      lines,
      options: { ...options, customDate: options.customDate?.toISOString() },
    }),
  });
}

export async function updateSale(
  saleId: string,
  updates: {
    quantitySold?: number;
    pricePerUnit?: number;
    discountType?: DiscountType | null;
    discountValue?: number | null;
    note?: string;
    saleDate?: Date;
  },
): Promise<void> {
  await jsonFetch(`/api/sales/${saleId}`, {
    method: "PATCH",
    body: JSON.stringify({
      ...updates,
      saleDate: updates.saleDate?.toISOString(),
    }),
  });
}

export async function voidSale(saleId: string): Promise<void> {
  await jsonFetch(`/api/sales/${saleId}`, { method: "DELETE" });
}

export async function markSalePaid(saleId: string): Promise<void> {
  await jsonFetch(`/api/sales/${saleId}/paid`, { method: "POST" });
}

export async function markInvoicePaid(invoiceId: string): Promise<void> {
  await jsonFetch(`/api/sales/invoice/${encodeURIComponent(invoiceId)}/paid`, {
    method: "POST",
  });
}

export async function bulkDeleteSales(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await jsonFetch("/api/sales/bulk", {
    method: "DELETE",
    body: JSON.stringify({ ids }),
  });
}

// ── POS sales-history page (audit 2026-12, final phase — A-4) ───────────────

export interface SalesHistoryRequestBody {
  asOf?: string | null;
  filters: SalesHistoryFilters;
  page: number;
  pageSize: number;
  tz: string;
  dayStarts: number[];
  dayCompare: DayCompareBounds;
  selectedIds?: string[];
}

export interface SalesHistoryView {
  asOf: string;
  page: number;
  pageSize: number;
  total: number;
  rows: Sale[];
  brands: string[];
  kpis: SalesKpis;
  dayTotals: number[];
  topProducts: TopProduct[];
  topCustomers: CustomerAggregate[];
  hours: HourBucket[];
  dayCompare: DayCompare;
  selected: Sale[];
}

/** One page of the history table plus the page's cards, computed on the
 *  server with the code the page used to run (lib/sales/history-model.ts). */
export async function getSalesHistoryPage(body: SalesHistoryRequestBody): Promise<SalesHistoryView> {
  const json = await jsonFetch<{
    data: Omit<SalesHistoryView, "rows" | "selected" | "topCustomers"> & {
      rows: SaleApiRow[];
      selected: SaleApiRow[];
      topCustomers: CustomerAggregateWire[];
    };
  }>("/api/sales/history", { method: "POST", body: JSON.stringify(body) });
  const d = json.data;
  return {
    ...d,
    rows: d.rows.map(reviveSale),
    selected: d.selected.map(reviveSale),
    topCustomers: d.topCustomers.map(aggregateFromWire),
  };
}

/** The non-returned lines of one invoice in the history window (receipt). */
export async function getInvoiceLinesForReceipt(invoiceId: string, asOf?: string | null): Promise<Sale[]> {
  const qs = new URLSearchParams({ invoice: invoiceId });
  if (asOf) qs.set("asOf", asOf);
  const json = await jsonFetch<{ data: SaleApiRow[] }>(`/api/sales/history?${qs}`);
  return json.data.map(reviveSale);
}

/** Product ids by their most recent sale, newest first, over the last 60
 *  days (returned lines included, as the POS's old scan of the sales list). */
export async function listRecentlySoldProductIds(limit = 100): Promise<string[]> {
  const json = await jsonFetch<{ data: { productId: string }[] }>(`/api/sales?recentProducts=${limit}`);
  return json.data.map((r) => r.productId);
}
