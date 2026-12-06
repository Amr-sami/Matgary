import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireTenant } from "@/lib/api/auth-helpers";
import { resolveBranchFilter } from "@/lib/api/branch-context";
import { getInvoiceLines, getSalesHistory } from "@/lib/repo/sales-history";
import { moneyVisibility, redactSalesHistory, seesCost, stripCost } from "@/lib/finance/visibility";
import { validationErrorResponse } from "@/lib/api/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POS sales-history page data, computed on the server (audit 2026-12, final
 * phase — A-4). Same access rule and branch scoping as GET /api/sales, which
 * the page used before. Read-only: POST only because the selection (ids) can
 * be long.
 *
 *   POST {filters, page, pageSize, tz, dayStarts, dayCompare, asOf?, selectedIds?}
 *        → one table page, the total, the brand list, every card's result,
 *          and the selected rows that still match the filters (export/print)
 *   GET  ?invoice=<id>&asOf=… → the non-returned lines of one invoice (receipt)
 */
const PAY = ["cash", "instapay", "wallet", "card", "deferred"] as const;

const bodySchema = z.object({
  asOf: z.string().datetime().nullable().optional(),
  filters: z.object({
    start: z.number().finite().nullable(),
    end: z.number().finite().nullable(),
    category: z.string().max(200).nullable(),
    gender: z.string().max(200).nullable(),
    brand: z.string().max(200).nullable(),
    status: z.enum(["all", "sold", "returned"]),
    discountOnly: z.boolean(),
    collectionsOn: z.boolean(),
    pay: z.enum(PAY).nullable(),
    collection: z.enum(["any", "pending", "confirmed", "rejected"]).nullable(),
    query: z.string().max(200),
    sort: z.enum(["newest", "oldest", "totalDesc", "totalAsc", "qtyDesc", "qtyAsc"]),
  }),
  page: z.number().int().min(1).max(100_000),
  pageSize: z.number().int().min(1).max(200),
  tz: z.string().max(64),
  dayStarts: z.array(z.number().finite()).max(62),
  dayCompare: z.object({
    startToday: z.number().finite(),
    endToday: z.number().finite(),
    startLast: z.number().finite(),
    endLast: z.number().finite(),
  }),
  selectedIds: z.array(z.string().uuid()).max(5000).optional(),
});

function validTz(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** A client-supplied asOf may only freeze the window in the past. */
function resolveAsOf(raw: string | null | undefined): Date {
  const now = Date.now();
  const t = raw ? Date.parse(raw) : NaN;
  return new Date(Number.isNaN(t) ? now : Math.min(t, now));
}

async function scope() {
  const r = await requireTenant();
  if (!r.ok) return { ok: false as const, response: r.response };
  return { ok: true as const, ctx: r.ctx };
}

export async function POST(req: NextRequest) {
  const s = await scope();
  if (!s.ok) return s.response;
  const filter = await resolveBranchFilter(s.ctx, req.nextUrl.searchParams.get("branchId"));
  if (!filter.ok) return NextResponse.json({ error: filter.error }, { status: filter.status });
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  const b = parsed.data;
  if (!validTz(b.tz)) return NextResponse.json({ error: "invalid time zone" }, { status: 400 });
  const data = await getSalesHistory(s.ctx.tenantId, filter.branchId, {
    asOf: resolveAsOf(b.asOf),
    filters: b.filters,
    page: b.page,
    pageSize: b.pageSize,
    tz: b.tz,
    dayStarts: b.dayStarts,
    dayCompare: b.dayCompare,
    selectedIds: b.selectedIds ?? [],
  });
  // SEC-09: per-line cost and the cost-derived profit/loss cards are unit
  // money (the filters can narrow the set to a single line).
  return NextResponse.json({
    data: redactSalesHistory(data, moneyVisibility(s.ctx)),
    branchId: filter.branchId,
  });
}

export async function GET(req: NextRequest) {
  const s = await scope();
  if (!s.ok) return s.response;
  const filter = await resolveBranchFilter(s.ctx, req.nextUrl.searchParams.get("branchId"));
  if (!filter.ok) return NextResponse.json({ error: filter.error }, { status: filter.status });
  const invoice = req.nextUrl.searchParams.get("invoice");
  if (!invoice || invoice.length > 40) return NextResponse.json({ error: "invalid invoice" }, { status: 400 });
  const lines = await getInvoiceLines(s.ctx.tenantId, filter.branchId, resolveAsOf(req.nextUrl.searchParams.get("asOf")), invoice);
  const data = seesCost(s.ctx) ? lines : stripCost(lines);
  return NextResponse.json({ data, branchId: filter.branchId });
}
