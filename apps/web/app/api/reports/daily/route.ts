// Daily structured report. Companion to /api/reports/weekly and
// /api/reports/monthly — same shape, one-day window. See weekly/route.ts for
// the design notes.
//
// GET /api/reports/daily?period=YYYY-MM-DD
//
// Target of the `report.daily` notification that cron/reports-tick sends
// (`/reports/daily?period=YYYY-MM-DD`). Before this route existed the link
// 404'd on the web and fell through to the inbox on mobile.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/api/auth-helpers";
import { moneyVisibility, redactMoney } from "@/lib/finance/visibility";
import { loadInsightsOverview } from "@/lib/repo/insights";
import { parseDay } from "@/lib/reports/periods";

export async function GET(req: NextRequest) {
  // SEC-08: same gate as /api/insights/overview (the report is that
  // payload); profit / COGS are nulled without view_profit.
  const r = await requirePermission("view_insights");
  if (!r.ok) return r.response;
  const period = req.nextUrl.searchParams.get("period");
  if (!period) {
    return NextResponse.json({ error: "period required (YYYY-MM-DD)" }, { status: 400 });
  }
  const from = parseDay(period);
  if (!from) {
    return NextResponse.json({ error: "INVALID_PERIOD" }, { status: 400 });
  }
  const to = new Date(from.getFullYear(), from.getMonth(), from.getDate(), 23, 59, 59, 999);
  // Storo has no branch concept in reports. Pass null so
  // loadInsightsOverview aggregates every row in the tenant.
  const overview = await loadInsightsOverview(r.ctx.tenantId, { from, to }, null);
  return NextResponse.json({
    kind: "daily",
    period: period.trim(),
    window: {
      from: from.toISOString(),
      to: to.toISOString(),
      year: from.getFullYear(),
      month: from.getMonth() + 1,
      day: from.getDate(),
    },
    overview: redactMoney(overview, moneyVisibility(r.ctx)),
    seesProfit: moneyVisibility(r.ctx).profit,
  });
}
