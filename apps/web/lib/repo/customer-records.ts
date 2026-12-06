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
import {
  aggregateToWire,
  customerKeyOf,
  summarizeCustomerRecords,
  toCustomerRecord,
  type CustomerAggregateWire,
  type CustomerSaleRecord,
  type CustomerSuggestion,
} from "@/lib/customer-page-model";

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

// ── Summaries + on-demand lines (audit 2026-12 follow-up) ───────────────────


export interface CustomerSummaryPayload {
  customers: CustomerAggregateWire[];
  suggestions: CustomerSuggestion[];
  salesWithCustomer: number;
  totalActiveSales: number;
  latestSale: CustomerSaleRecord | null;
}

/** The page's numbers, computed here from exactly the records the browser
 *  used to receive (same query, same order, same projection). */
export async function getCustomerSummaries(
  tenantId: string,
  branchId?: string | null,
): Promise<CustomerSummaryPayload> {
  const d = await getCustomerPageData(tenantId, branchId);
  const records = d.records.map(toCustomerRecord);
  const s = summarizeCustomerRecords(records);
  return {
    customers: s.customers.map(aggregateToWire),
    suggestions: s.suggestions,
    salesWithCustomer: s.salesWithCustomer,
    totalActiveSales: d.totalActiveSales,
    latestSale: d.latestSale ? toCustomerRecord(d.latestSale) : null,
  };
}

/**
 * One customer's lines, for the expanded row: the records whose
 * customerKeyOf(...) equals `key`, in the same order as the full list.
 *
 * SQL only narrows to a guaranteed superset, the exact key test runs in JS:
 *  - a phone key is the trimmed phone, so it is a substring of the stored
 *    phone (`position(key in phone) > 0`);
 *  - a name key only arises when the trimmed phone is empty, i.e. the stored
 *    phone is NULL or whitespace — it contains no digit or Latin letter.
 */
export async function getCustomerLines(
  tenantId: string,
  branchId: string | null | undefined,
  key: string,
): Promise<CustomerSaleRecord[]> {
  return withTenant(tenantId, async (tx) => {
    const scope = [eq(sales.tenantId, tenantId), eq(sales.isReturned, false)];
    if (branchId) scope.push(eq(sales.branchId, branchId));
    // (A phone that itself starts with "name:" is still covered by the
    // substring test, so name keys check both.)
    const narrow = key.startsWith("name:")
      ? sql`(${sales.customerPhone} is null or ${sales.customerPhone} !~ '[0-9A-Za-z]' or position(${key} in ${sales.customerPhone}) > 0)`
      : sql`position(${key} in ${sales.customerPhone}) > 0`;
    const rows = await tx
      .select()
      .from(sales)
      .where(and(...scope, sql`(${sales.customerName} is not null or ${sales.customerPhone} is not null)`, narrow))
      .orderBy(desc(sales.saleDate));
    return rows.map(rowToSale).map(toCustomerRecord).filter((r) => customerKeyOf(r) === key);
  });
}
