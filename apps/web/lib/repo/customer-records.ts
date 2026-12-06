// The web customers page's data (audit 2026-12, A5/W2).
//
// The page used to download the store's ENTIRE sales history (/api/sales?all=1)
// and aggregate it in the browser. Every consumer of those rows — the
// per-customer aggregates, the customer row's invoices and the settle modals —
// skips returned lines and lines with neither a customer name nor a phone.
// Only two diagnostics looked at the rest: the count of non-returned sales and
// the newest non-returned sale. So the page now gets:
//   - records: non-returned lines that carry a customer name or phone
//     (a superset of what the aggregators keep — they still apply their own
//     trimmed name/phone checks, so their results are unchanged);
//   - totalActiveSales and latestSale, computed in SQL.
// Rows go through the same rowToSale mapper as /api/sales, so every field
// value is identical to before.

import { and, count, desc, eq, sql } from "drizzle-orm";
import { withTenant } from "@/lib/db";
import { sales } from "@/lib/db/schema";
import { rowToSale } from "@/lib/repo/operations";
import type { Sale } from "@/lib/types";

export interface CustomerPageData {
  records: Sale[];
  totalActiveSales: number;
  latestSale: Sale | null;
}

export async function getCustomerPageData(
  tenantId: string,
  branchId?: string | null,
): Promise<CustomerPageData> {
  return withTenant(tenantId, async (tx) => {
    const scope = [eq(sales.tenantId, tenantId), eq(sales.isReturned, false)];
    if (branchId) scope.push(eq(sales.branchId, branchId));

    const rows = await tx
      .select()
      .from(sales)
      .where(and(...scope, sql`(${sales.customerName} is not null or ${sales.customerPhone} is not null)`))
      .orderBy(desc(sales.saleDate));

    const [{ n }] = await tx.select({ n: count() }).from(sales).where(and(...scope));

    const [latest] = await tx
      .select()
      .from(sales)
      .where(and(...scope))
      .orderBy(desc(sales.saleDate))
      .limit(1);

    return {
      records: rows.map(rowToSale),
      totalActiveSales: Number(n),
      latestSale: latest ? rowToSale(latest) : null,
    };
  });
}
