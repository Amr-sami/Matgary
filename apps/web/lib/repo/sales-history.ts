// Server side of the POS sales-history page (audit 2026-12, final phase — A-4).
// See lib/sales/history-model.ts for what moved and why it is identical.
//
// Window: the page used GET /api/sales (the last 60 days at request time).
// Here the same window is anchored at `asOf`, which the first page request
// fixes and every later page request repeats: a sale recorded while someone
// pages through the table (sale_date after asOf) cannot shift rows between
// pages, so none is shown twice or skipped. Refreshing (after a sale, a
// return, an edit) asks for a new asOf.

import { listSales } from "@/lib/repo/operations";
import { aggregateToWire, type CustomerAggregateWire } from "@/lib/customer-page-model";
import {
  baseOrder,
  brandsOf,
  computeDayCompare,
  computeDayTotals,
  computeHourHeatmap,
  computeKpis,
  computeTopCustomers,
  computeTopProducts,
  filterAndSort,
  inDateRange,
  type DayCompare,
  type DayCompareBounds,
  type HourBucket,
  type SalesHistoryFilters,
  type SalesKpis,
  type TopProduct,
} from "@/lib/sales/history-model";
import type { Sale } from "@/lib/types";

export const HISTORY_WINDOW_DAYS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface SalesHistoryRequest {
  asOf: Date;
  filters: SalesHistoryFilters;
  page: number;
  pageSize: number;
  tz: string;
  dayStarts: number[];
  dayCompare: DayCompareBounds;
  /** Rows the user ticked; answered as the ones still matching the filters,
   *  in table order (the page's `selectedSales`). */
  selectedIds: string[];
}

export interface SalesHistoryPayload {
  asOf: string;
  /** The requested page (clamped to the last page, as the page's effect did). */
  page: number;
  pageSize: number;
  /** Rows matching every filter — the "{n} invoices" label and the pager. */
  total: number;
  rows: Sale[];
  brands: string[];
  kpis: SalesKpis;
  dayTotals: number[];
  topProducts: TopProduct[];
  topCustomers: CustomerAggregateWire[];
  hours: HourBucket[];
  dayCompare: DayCompare;
  selected: Sale[];
}

/** Every sale of the 60-day window ending at asOf, in the deterministic base
 *  order (newest first, id as the tie-breaker). */
export async function loadHistoryWindow(
  tenantId: string,
  branchId: string | null | undefined,
  asOf: Date,
): Promise<Sale[]> {
  const since = new Date(asOf.getTime() - HISTORY_WINDOW_DAYS * DAY_MS);
  return baseOrder(await listSales(tenantId, branchId, since, asOf));
}

export async function getSalesHistory(
  tenantId: string,
  branchId: string | null | undefined,
  req: SalesHistoryRequest,
): Promise<SalesHistoryPayload> {
  const window = await loadHistoryWindow(tenantId, branchId, req.asOf);
  const ranged = inDateRange(window, req.filters.start, req.filters.end);
  const filtered = filterAndSort(ranged, req.filters);
  const totalPages = Math.max(1, Math.ceil(filtered.length / req.pageSize));
  const page = Math.min(Math.max(1, req.page), totalPages);
  const startIdx = (page - 1) * req.pageSize;
  const picked = new Set(req.selectedIds);
  return {
    asOf: req.asOf.toISOString(),
    page,
    pageSize: req.pageSize,
    total: filtered.length,
    rows: filtered.slice(startIdx, startIdx + req.pageSize),
    brands: brandsOf(window),
    kpis: computeKpis(ranged),
    dayTotals: computeDayTotals(ranged, req.dayStarts),
    topProducts: computeTopProducts(ranged),
    topCustomers: computeTopCustomers(ranged).map(aggregateToWire),
    hours: computeHourHeatmap(ranged, req.tz),
    dayCompare: computeDayCompare(window, req.dayCompare),
    selected: picked.size ? filtered.filter((r) => picked.has(r.id)) : [],
  };
}

/** Lines of one invoice in the window (the page's multi-line receipt lookup:
 *  `sales.filter(s => s.invoiceId === id && !s.isReturned)`). */
export async function getInvoiceLines(
  tenantId: string,
  branchId: string | null | undefined,
  asOf: Date,
  invoiceId: string,
): Promise<Sale[]> {
  const window = await loadHistoryWindow(tenantId, branchId, asOf);
  return window.filter((s) => s.invoiceId === invoiceId && !s.isReturned);
}
