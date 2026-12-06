import { NextRequest, NextResponse } from "next/server";
import { requireTenant } from "@/lib/api/auth-helpers";
import { resolveBranchFilter } from "@/lib/api/branch-context";
import { getCustomerLines, getCustomerPageData, getCustomerSummaries } from "@/lib/repo/customer-records";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/customers/records — the web customers page's data.
 *
 *   ?view=summary  per-customer aggregates + POS suggestions, computed on the
 *                  server with the same functions the browser used (audit
 *                  2026-12 follow-up; ~20× smaller for a 2k-customer store).
 *   ?key=<key>     one customer's lines (customerKeyOf), for the expanded row.
 *   (none)         customer-bearing sales lines + two diagnostics — the
 *                  previous format, kept for browsers on an older bundle.
 *
 * Same access rule and branch scoping as GET /api/sales (audit 2026-12, A5/W2).
 */
export async function GET(req: NextRequest) {
  const r = await requireTenant();
  if (!r.ok) return r.response;
  const filter = await resolveBranchFilter(r.ctx, req.nextUrl.searchParams.get("branchId"));
  if (!filter.ok) {
    return NextResponse.json({ error: filter.error }, { status: filter.status });
  }
  const sp = req.nextUrl.searchParams;
  if (sp.get("view") === "summary") {
    const data = await getCustomerSummaries(r.ctx.tenantId, filter.branchId);
    return NextResponse.json({ data, branchId: filter.branchId });
  }
  const key = sp.get("key");
  if (key !== null) {
    if (key.length === 0 || key.length > 300) {
      return NextResponse.json({ error: "invalid key" }, { status: 400 });
    }
    const data = await getCustomerLines(r.ctx.tenantId, filter.branchId, key);
    return NextResponse.json({ data, branchId: filter.branchId });
  }
  const data = await getCustomerPageData(r.ctx.tenantId, filter.branchId);
  return NextResponse.json({ data, branchId: filter.branchId });
}
