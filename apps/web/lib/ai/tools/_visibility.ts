// SEC-20 — central money-visibility pass for AI tools.
//
// Applies the rules in lib/finance/visibility.ts to every READ tool result
// before the model sees it (the model's answer is shown to the user, so what
// the model sees is what the user sees):
//
//   • no view_cost  → unit-cost keys (costPrice, costPriceAtSale, unitCost,
//     tiedUpValue, …) are removed, at any depth. Exception: purchasing tools
//     keep supplier prices for `manage_purchases` holders (same decision as
//     the REST purchase-order routes — the purchasing workflow needs them).
//   • no view_profit → aggregate profit / margin / COGS keys are nulled.
//   • per-product tools (UNIT_PROFIT_TOOLS) → profit / margin need view_cost
//     AND view_profit.
//
// `render_*` results are not rewritten: they are built from model-supplied
// args (which already passed through this filter) or server builders that
// carry no cost. `preview_*` (staged writes) only get the unit-cost strip —
// their profit-ish keys are values the user is about to write, and the
// HMAC-signed params live server-side, untouched by this pass.

import {
  moneyVisibility,
  nullProfit,
  seesPurchaseCost,
  stripCost,
} from "@/lib/finance/visibility";

import type { AgentContext } from "../context";
import type { ToolResult } from "./types";

/** Tools whose rows are per product: profit / margin there is unit money. */
export const UNIT_PROFIT_TOOLS: ReadonlySet<string> = new Set([
  "get_product_profitability",
  "get_product",
  "search_products",
  "get_product_sales_history",
  "get_dead_stock_products",
  "get_zero_cost_products",
]);

/** Purchasing reads: supplier unit prices visible to manage_purchases too. */
export const PURCHASE_COST_TOOLS: ReadonlySet<string> = new Set([
  "list_supplier_products",
  "get_purchase_order_details",
  "get_recent_purchase_orders",
  "get_purchases_summary",
  "list_unpaid_purchase_orders",
  "preview_create_purchase",
  "preview_record_purchase_payment",
  "preview_record_supplier_account_payment",
]);

/** Tools whose entire answer is a cost figure. */
const COST_ONLY_TOOLS: Readonly<Record<string, "cost" | "purchase">> = {
  // Σ quantity × cost price — inventory valuation at cost.
  get_inventory_value: "cost",
  // First / latest unit cost paid to a supplier for a product.
  get_supplier_price_history: "purchase",
};

function isPassThrough(name: string): boolean {
  return name.startsWith("render_");
}

export function toolCostGateRefusal(
  ctx: AgentContext,
  name: string,
): ToolResult | null {
  const gate = COST_ONLY_TOOLS[name];
  if (!gate) return null;
  const ok = gate === "cost" ? moneyVisibility(ctx).cost : seesPurchaseCost(ctx);
  if (ok) return null;
  return {
    ok: false,
    error: "FORBIDDEN",
    reason:
      gate === "cost"
        ? "Missing permission: view_cost"
        : "Missing permission: view_cost or manage_purchases",
  };
}

export function redactToolResult(
  ctx: AgentContext,
  name: string,
  result: ToolResult,
): ToolResult {
  if (!result.ok || isPassThrough(name)) return result;
  const v = moneyVisibility(ctx);
  let out: ToolResult = result;
  const keepCost =
    v.cost || (PURCHASE_COST_TOOLS.has(name) && seesPurchaseCost(ctx));
  if (!keepCost) out = stripCost(out);
  if (name.startsWith("preview_")) return out;
  const seesProfitHere = UNIT_PROFIT_TOOLS.has(name) ? v.unitProfit : v.profit;
  if (!seesProfitHere) out = nullProfit(out);
  return out;
}
