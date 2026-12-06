import { NextRequest, NextResponse } from "next/server";
import { requireTenant } from "@/lib/api/auth-helpers";
import { resolveBranchFilter } from "@/lib/api/branch-context";
import { getCustomerPageData } from "@/lib/repo/customer-records";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/customers/records — the web customers page's data: customer-bearing
 * sales lines plus two diagnostics (see lib/repo/customer-records.ts).
 * Same access rule and branch scoping as GET /api/sales, which the page used
 * before (audit 2026-12, A5/W2).
 */
export async function GET(req: NextRequest) {
  const r = await requireTenant();
  if (!r.ok) return r.response;
  const filter = await resolveBranchFilter(r.ctx, req.nextUrl.searchParams.get("branchId"));
  if (!filter.ok) {
    return NextResponse.json({ error: filter.error }, { status: filter.status });
  }
  const data = await getCustomerPageData(r.ctx.tenantId, filter.branchId);
  return NextResponse.json({ data, branchId: filter.branchId });
}
