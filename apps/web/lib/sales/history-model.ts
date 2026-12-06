// POS sales-history page model (audit 2026-12, final phase — A-4).
//
// The /sales page used to download every sale of the last 60 days (25 MB for
// the large synthetic store) and compute, in the browser: the history table's
// filter/sort/paging, the brand list, the KPI cards, the 30-day chart, top
// products, top customers, the hour heatmap and the day comparison.
//
// The server now runs THIS code over the same rows (rowToSale, same window)
// and sends one page of the table plus each card's result. Every predicate and
// every calculation below was moved verbatim from the page or the card; the
// only inputs that used to be implicit are now parameters:
//   - local-time boundaries (day starts, "today", the range) — computed by
//     the browser exactly as before and sent as epoch ms;
//   - the browser's time zone, for the heatmap's local hour.
// Pure: no server-only or client-only imports.

import { buildCustomerAggregates } from "@/lib/customers";
import type { Category, Gender, PaymentMethod, Sale } from "@/lib/types";

export type SalesSortKey = "newest" | "oldest" | "totalDesc" | "totalAsc" | "qtyDesc" | "qtyAsc";
export type SalesStatusFilter = "all" | "sold" | "returned";
export type SalesCollectionFilter = "any" | "pending" | "confirmed" | "rejected";

export interface SalesHistoryFilters {
  /** Inclusive local-time range in epoch ms; null = open end ("all"). */
  start: number | null;
  end: number | null;
  category: Category | null;
  gender: Gender | null;
  brand: string | null;
  status: SalesStatusFilter;
  discountOnly: boolean;
  /** Only sent when the collections feature is on (the page's rule). */
  collectionsOn: boolean;
  pay: PaymentMethod | null;
  collection: SalesCollectionFilter | null;
  query: string;
  sort: SalesSortKey;
}

/** Deterministic base order: newest first, id as the tie-breaker. Every
 *  sort below is stable, so equal keys keep this order. */
export function baseOrder(rows: Sale[]): Sale[] {
  return [...rows].sort((a, b) => {
    const d = b.saleDate.getTime() - a.saleDate.getTime();
    if (d !== 0) return d;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });
}

/** Moved verbatim from app/sales/page.tsx (brands). */
export function brandsOf(sales: Sale[]): string[] {
  const set = new Set<string>();
  for (const s of sales) {
    if (s.brand && s.brand.trim()) set.add(s.brand.trim());
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, "ar"));
}

/** Moved verbatim from app/sales/page.tsx (dateRangedSales). */
export function inDateRange(sales: Sale[], start: number | null, end: number | null): Sale[] {
  return sales.filter((s) => {
    const t = s.saleDate.getTime();
    if (start && t < start) return false;
    if (end && t > end) return false;
    return true;
  });
}

/** Moved verbatim from app/sales/page.tsx (filteredSales). */
export function filterAndSort(dateRangedSales: Sale[], f: SalesHistoryFilters): Sale[] {
  const q = f.query.trim().toLowerCase();
  const result = dateRangedSales.filter((s) => {
    if (f.category && s.category !== f.category) return false;
    if (f.gender && s.gender !== f.gender) return false;
    if (f.brand && s.brand !== f.brand) return false;
    if (f.status === "sold" && s.isReturned) return false;
    if (f.status === "returned" && !s.isReturned) return false;
    if (f.discountOnly && !(s.discountAmount && s.discountAmount > 0)) return false;
    if (f.collectionsOn && f.pay && s.paymentMethod !== f.pay) return false;
    if (f.collectionsOn && f.collection) {
      if (f.collection === "any" ? s.collectionStatus == null : s.collectionStatus !== f.collection) {
        return false;
      }
    }
    if (q) {
      const hay =
        `${s.productName} ${s.brand || ""} ${s.note || ""} ${s.customerName || ""} ${s.customerPhone || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const sorted = [...result];
  sorted.sort((a, b) => {
    switch (f.sort) {
      case "newest":
        return b.saleDate.getTime() - a.saleDate.getTime();
      case "oldest":
        return a.saleDate.getTime() - b.saleDate.getTime();
      case "totalDesc":
        return b.totalPrice - a.totalPrice;
      case "totalAsc":
        return a.totalPrice - b.totalPrice;
      case "qtyDesc":
        return b.quantitySold - a.quantitySold;
      case "qtyAsc":
        return a.quantitySold - b.quantitySold;
    }
  });
  return sorted;
}

// ── Cards ───────────────────────────────────────────────────────────────────

export interface SalesKpis {
  invoices: number;
  revenue: number;
  grossSubtotal: number;
  totalDiscount: number;
  profit: number;
  lossAmount: number;
  lossLines: number;
  avgBasket: number;
  avgDiscountFraction: number;
}

/** Moved verbatim from components/sales/SalesKpiCards.tsx. */
export function computeKpis(sales: Sale[]): SalesKpis {
  const active = sales.filter((s) => !s.isReturned);
  const invoices = active.length;
  const revenue = active.reduce((s, x) => s + x.totalPrice, 0);
  const grossSubtotal = active.reduce((s, x) => s + x.subtotal, 0);
  const totalDiscount = active.reduce((s, x) => s + (x.discountAmount || 0), 0);
  let profit = 0;
  let lossAmount = 0;
  let lossLines = 0;
  for (const x of active) {
    const cost = typeof x.costPriceAtSale === "number" ? x.costPriceAtSale * x.quantitySold : 0;
    const linePnL = x.totalPrice - cost;
    profit += linePnL;
    if (linePnL < 0) {
      lossLines += 1;
      lossAmount += linePnL;
    }
  }
  const avgBasket = invoices > 0 ? Math.round(revenue / invoices) : 0;
  const avgDiscountFraction = grossSubtotal > 0 ? totalDiscount / grossSubtotal : 0;
  return { invoices, revenue, grossSubtotal, totalDiscount, profit, lossAmount, lossLines, avgBasket, avgDiscountFraction };
}

/** SalesChart's day totals. `dayStarts` = the browser's local midnights the
 *  card used to build (oldest first) plus the next local midnight after the
 *  last day. The card put a sale in day i when its local midnight equalled
 *  dayStarts[i], i.e. dayStarts[i] <= t < dayStarts[i + 1]. */
export function computeDayTotals(sales: Sale[], dayStarts: number[]): number[] {
  const totals = new Array(Math.max(0, dayStarts.length - 1)).fill(0) as number[];
  for (const s of sales) {
    if (s.isReturned) continue;
    const t = s.saleDate.getTime();
    for (let i = 0; i < totals.length; i++) {
      if (t >= dayStarts[i]! && t < dayStarts[i + 1]!) {
        totals[i]! += s.totalPrice;
        break;
      }
    }
  }
  return totals;
}

export interface TopProduct {
  name: string;
  brand?: string;
  qty: number;
  revenue: number;
}

/** Moved verbatim from components/sales/TopProductsCard.tsx. */
export function computeTopProducts(sales: Sale[], limit = 5): TopProduct[] {
  const map = new Map<string, TopProduct>();
  for (const s of sales) {
    if (s.isReturned) continue;
    const key = s.productId;
    const cur = map.get(key) || { name: s.productName, brand: s.brand, qty: 0, revenue: 0 };
    cur.qty += s.quantitySold;
    cur.revenue += s.totalPrice;
    map.set(key, cur);
  }
  return Array.from(map.values())
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, limit);
}

/** Moved verbatim from components/sales/TopCustomersCard.tsx. */
export function computeTopCustomers(sales: Sale[], limit = 5) {
  const customers = buildCustomerAggregates(sales);
  return customers.sort((a, b) => b.lifetimeValue - a.lifetimeValue).slice(0, limit);
}

export interface HourBucket {
  hour: number;
  count: number;
  revenue: number;
}

/** The hour of `d` in time zone `tz` (what `getHours()` returns in a browser
 *  running in that zone). */
export function localHour(d: Date, tz: string): number {
  const h = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hourCycle: "h23" }).format(d);
  return Number(h) % 24;
}

/** HourHeatmap, with the browser's zone made explicit. */
export function computeHourHeatmap(sales: Sale[], tz: string): HourBucket[] {
  const out = Array.from({ length: 24 }, (_, h) => ({ hour: h, count: 0, revenue: 0 }));
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", hourCycle: "h23" });
  for (const s of sales) {
    if (s.isReturned) continue;
    const h = Number(fmt.format(s.saleDate)) % 24;
    out[h]!.count += 1;
    out[h]!.revenue += s.totalPrice;
  }
  return out;
}

export interface DayCompareBounds {
  startToday: number;
  endToday: number;
  startLast: number;
  endLast: number;
}
export interface DayCompare {
  today: number;
  lastWeek: number;
  todayCount: number;
  lastCount: number;
}

/** Moved verbatim from components/sales/DayCompareCard.tsx; the four local
 *  boundaries are computed by the browser exactly as the card did. */
export function computeDayCompare(sales: Sale[], b: DayCompareBounds): DayCompare {
  let today = 0;
  let lastWeek = 0;
  let todayCount = 0;
  let lastCount = 0;
  for (const s of sales) {
    if (s.isReturned) continue;
    const ts = s.saleDate.getTime();
    if (ts >= b.startToday && ts <= b.endToday) {
      today += s.totalPrice;
      todayCount += 1;
    } else if (ts >= b.startLast && ts <= b.endLast) {
      lastWeek += s.totalPrice;
      lastCount += 1;
    }
  }
  return { today, lastWeek, todayCount, lastCount };
}

/** The browser-side boundaries, built exactly as the cards built them. */
export function browserBoundaries(now: Date, days = 30): { dayStarts: number[]; dayCompare: DayCompareBounds } {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const dayStarts: number[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    dayStarts.push(d.getTime());
  }
  const next = new Date(today);
  next.setDate(today.getDate() + 1);
  dayStarts.push(next.getTime());

  const startToday = new Date(now);
  startToday.setHours(0, 0, 0, 0);
  const endToday = new Date(now);
  endToday.setHours(23, 59, 59, 999);
  const startLast = new Date(startToday);
  startLast.setDate(startLast.getDate() - 7);
  const endLast = new Date(endToday);
  endLast.setDate(endLast.getDate() - 7);
  return {
    dayStarts,
    dayCompare: {
      startToday: startToday.getTime(),
      endToday: endToday.getTime(),
      startLast: startLast.getTime(),
      endLast: endLast.getTime(),
    },
  };
}
