// Central server-side visibility rules for money that staff may not see
// (security remediation SEC-08 / SEC-09 / SEC-10 / SEC-20).
//
// Every response that carries cost, profit, margin or COGS passes through the
// helpers below before it leaves the server. UI hiding is never the control.
//
// THE RULE (documented in SCRATCH notes-fin and referenced by tests):
//
//   1. AGGREGATE profit — store/period/category/brand totals of grossProfit,
//      netProfit, operatingProfit, margins, and the aggregate COGS that sits
//      next to them (COGS = revenue − grossProfit, so it is the same secret) —
//      needs `view_profit`. Without it the keys stay in the payload with value
//      `null` (shape-stable for clients) and a `seesProfit:false` flag where
//      the route already had one.
//
//   2. UNIT cost — a product's costPrice, a sale line's costPriceAtSale, unit
//      cost, inventory valuation at cost, a supplier price list, a per-product
//      COGS — needs `view_cost`. Without it the keys are REMOVED from the
//      payload (absent, not null), so a client cannot mistake "no access" for
//      "cost is zero".
//
//   3. PER-PRODUCT profit / margin (a product's grossProfit, margin, profit,
//      and the per-product `cost` next to it) reveals unit cost by arithmetic
//      (price − profit/qty), so it needs BOTH `view_cost` AND `view_profit`.
//
// Owner passes every check implicitly (`can()`); `view_cost` is never part of
// a level preset, so by default nobody but the owner sees rules 2 and 3.
//
// These helpers never compute anything: they only null or delete fields on a
// copy. Values an authorised viewer receives are byte-identical to before.

import { can, type PermissionPrincipal } from "@/lib/permissions";

export interface MoneyVisibility {
  /** Aggregate profit / margin / COGS (rule 1). */
  profit: boolean;
  /** Unit cost fields (rule 2). */
  cost: boolean;
  /** Per-product profit and margin (rule 3) = profit && cost. */
  unitProfit: boolean;
}

export function seesProfit(p: PermissionPrincipal | null | undefined): boolean {
  return can(p, "view_profit");
}

export function seesCost(p: PermissionPrincipal | null | undefined): boolean {
  return can(p, "view_cost");
}

export function moneyVisibility(
  p: PermissionPrincipal | null | undefined,
): MoneyVisibility {
  const profit = seesProfit(p);
  const cost = seesCost(p);
  return { profit, cost, unitProfit: profit && cost };
}

/** Full visibility — for owner-only paths and internal callers. */
export const FULL_VISIBILITY: MoneyVisibility = Object.freeze({
  profit: true,
  cost: true,
  unitProfit: true,
});

/** Aggregate profit keys (rule 1). Nulled, never removed. */
export const PROFIT_KEYS: ReadonlySet<string> = new Set([
  "netProfit",
  "grossProfit",
  "operatingProfit",
  "profit",
  "margin",
  "marginPct",
  "grossMargin",
  "netMargin",
  "cogs",
  "costOfGoodsSold",
  "totalCostOfGoods",
  "cost",
  "totalCost",
]);

/** Unit cost keys (rule 2). Removed from the payload. */
export const COST_KEYS: ReadonlySet<string> = new Set([
  "costPrice",
  "costPriceAtSale",
  "unitCost",
  "avgCost",
  "lastCost",
  "costValue",
  "valueAtCost",
  "inventoryValueAtCost",
  "stockValueAtCost",
  "tiedUpValue",
  "unitMargin",
]);

type Json = unknown;

function walk(value: Json, fn: (obj: Record<string, unknown>) => void): Json {
  if (Array.isArray(value)) return value.map((v) => walk(v, fn));
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = walk(v, fn);
    }
    fn(out);
    return out;
  }
  return value;
}

/** Rule 1: null every aggregate profit key, at any depth. Returns a copy. */
export function nullProfit<T>(value: T): T {
  return walk(value, (o) => {
    for (const k of Object.keys(o)) if (PROFIT_KEYS.has(k)) o[k] = null;
  }) as T;
}

/** Rule 2: remove every unit-cost key, at any depth. Returns a copy. */
export function stripCost<T>(value: T): T {
  return walk(value, (o) => {
    for (const k of Object.keys(o)) if (COST_KEYS.has(k)) delete o[k];
  }) as T;
}

/**
 * Apply rules 1 and 2 to a whole payload for a viewer. Use for responses
 * whose profit keys are aggregates (store, period, category, brand).
 */
export function redactMoney<T>(value: T, v: MoneyVisibility): T {
  let out = value;
  if (!v.cost) out = stripCost(out);
  if (!v.profit) out = nullProfit(out);
  return out;
}

/**
 * Rule 3: per-product rows. Without view_cost AND view_profit, every profit
 * key (incl. the per-product `cost`) is nulled and every unit-cost key is
 * removed. Returns a copy.
 */
export function redactUnitMoney<T>(value: T, v: MoneyVisibility): T {
  let out = value;
  if (!v.cost) out = stripCost(out);
  if (!v.unitProfit) out = nullProfit(out);
  return out;
}

/** Keys of the sales-history KPI block derived from per-line cost. */
const SALES_KPI_UNIT_KEYS = ["profit", "lossAmount", "lossLines"] as const;

/**
 * POS sales-history payload (`/api/sales/history`, `/sales` page). Rows lose
 * `costPriceAtSale` without view_cost; the profit / loss cards are nulled
 * without view_cost AND view_profit because the filters can narrow them to a
 * single sale line (rule 3).
 */
export function redactSalesHistory<T extends { kpis: object }>(
  payload: T,
  v: MoneyVisibility,
): T {
  let out = payload;
  if (!v.cost) out = stripCost(out);
  if (!v.unitProfit) {
    const kpis: Record<string, unknown> = { ...out.kpis };
    for (const k of SALES_KPI_UNIT_KEYS) if (k in kpis) kpis[k] = null;
    out = { ...out, kpis };
  }
  return out;
}

/**
 * Inventory-count report (`/api/inventory-counts/[id]/report`, `.pdf`, the
 * count-result email). Value impact is stock delta × cost price, so it is
 * unit cost (rule 2). Nulled rather than removed: the report type, the PDF and
 * both UIs already treat null as "no cost on file".
 */
export function redactCountReport<
  T extends {
    summary: { financialImpact: number | null };
    lines: Array<{ valueImpact: number | null }>;
  },
>(report: T, v: MoneyVisibility): T {
  if (v.cost) return report;
  return {
    ...report,
    summary: { ...report.summary, financialImpact: null },
    lines: report.lines.map((l) => ({ ...l, valueImpact: null })),
  };
}

/**
 * Purchase orders (SEC-09 decision). A PO line's unit cost IS the supplier
 * price — the purchasing workflow (build, edit, receive, pay a PO) cannot
 * work without it, so principals holding `manage_purchases` keep it even
 * without `view_cost`: granting purchasing means granting supplier prices.
 * A read-only purchases viewer (view_purchases only, no view_cost) gets the
 * PO header and totals (payables) but not the per-line unit cost / line
 * total.
 */
export function seesPurchaseCost(p: PermissionPrincipal | null | undefined): boolean {
  return can(p, "view_cost") || can(p, "manage_purchases");
}

export function redactPurchaseOrderItems<
  T extends { items: Array<{ unitCost?: number; lineTotal?: number }> },
>(po: T, p: PermissionPrincipal | null | undefined): T {
  if (seesPurchaseCost(p)) return po;
  return {
    ...po,
    items: po.items.map((i) => {
      const { unitCost: _u, lineTotal: _l, ...rest } = i;
      void _u;
      void _l;
      return rest;
    }),
  } as T;
}
