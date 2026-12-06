// GET /api/financials/profitability/products — product profitability.
// Requires view_financials; per-product COGS / profit / margin also need
// view_profit AND view_cost (they reveal unit cost — rule 3 in
// lib/finance/visibility.ts) and are nulled otherwise. Uses historical
// costPriceAtSale snapshot.

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

import { requirePermission } from "@/lib/api/auth-helpers";
import { moneyVisibility, redactUnitMoney } from "@/lib/finance/visibility";
import {
  DEFAULT_REPORTING_TZ,
  isDatePresetKey,
  resolvePreset,
  type DatePresetKey,
} from "@/lib/finance/dates";
import { computeProductProfitability } from "@/lib/finance/profitability";
import { zText } from "@/lib/validation/schemas";

const querySchema = z.object({
  preset: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  search: zText(200).optional(),
  sort: z.enum(["revenue", "grossProfit", "margin", "quantity"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

export async function GET(req: NextRequest) {
  const r = await requirePermission("view_financials");
  if (!r.ok) return r.response;

  const parsed = querySchema.safeParse(
    Object.fromEntries(req.nextUrl.searchParams),
  );
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_query" }, { status: 400 });
  }
  const q = parsed.data;
  const preset: DatePresetKey = isDatePresetKey(q.preset)
    ? q.preset
    : q.from && q.to
      ? "custom"
      : "this_month";
  const period = resolvePreset(preset, {
    tz: DEFAULT_REPORTING_TZ,
    customFrom: q.from,
    customTo: q.to,
  });

  const vis = moneyVisibility(r.ctx);
  // Ranking by a redacted figure would still leak it — fall back to revenue.
  const sort =
    !vis.unitProfit && (q.sort === "grossProfit" || q.sort === "margin") ? "revenue" : q.sort;
  const { rows, total } = await computeProductProfitability(r.ctx.tenantId, period, {
    search: q.search,
    sort,
    limit: q.limit,
    offset: q.offset,
  });

  // Redaction: hide cogs/grossProfit/margin unless the caller holds
  // view_profit AND view_cost. Revenue + units sold remain visible so a
  // store manager who tracks spend but not margin is still useful.
  const seesProfit = vis.unitProfit;
  const safeRows = redactUnitMoney(rows, vis);

  return NextResponse.json({
    data: safeRows,
    total,
    seesProfit,
    period: { from: period.from.toISOString(), to: period.to.toISOString() },
  });
}
