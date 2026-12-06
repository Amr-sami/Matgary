import { can } from "@/lib/permissions";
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
 * Same branch scoping as GET /api/sales (audit 2026-12, A5/W2).
 *
 * Access (SEC-28 / A1-07):
 *   - `view_customers`: everything below.
 *   - `record_sales` without `view_customers` (a cashier on a custom
 *     permission set): ?view=summary returns ONLY the POS autocomplete
 *     suggestions (name, phone, invoice count) — no aggregates, balances or
 *     lifetime value; ?key= and the legacy line format are refused.
 *   - neither: 403.
 */
export async function GET(req: NextRequest) {
  const r = await requireTenant();
  if (!r.ok) return r.response;
  const seesCustomers = can(r.ctx, "view_customers");
  if (!seesCustomers && !can(r.ctx, "record_sales")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const filter = await resolveBranchFilter(r.ctx, req.nextUrl.searchParams.get("branchId"));
  if (!filter.ok) {
    return NextResponse.json({ error: filter.error }, { status: filter.status });
  }
  const sp = req.nextUrl.searchParams;
  if (sp.get("view") === "summary") {
    const data = await getCustomerSummaries(r.ctx.tenantId, filter.branchId);
    if (!seesCustomers) {
      return NextResponse.json({
        data: {
          customers: [],
          suggestions: data.suggestions.map((s) => ({ name: s.name, phone: s.phone, invoiceCount: s.invoiceCount })),
          salesWithCustomer: 0,
          totalActiveSales: 0,
          latestSale: null,
        },
        branchId: filter.branchId,
      });
    }
    return NextResponse.json({ data, branchId: filter.branchId });
  }
  if (!seesCustomers) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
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
