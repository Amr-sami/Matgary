// Customer summaries computed once on the server (audit 2026-12 follow-up,
// customers page 11.7 MB → summaries).
//
// The customers page and the POS name/phone autocomplete used to download
// every customer-bearing sales line and aggregate in the browser. Now the
// server runs the SAME functions over the SAME 13-field records and sends the
// results; a customer's lines are fetched only when their row is expanded.
//
// Everything here is pure and shared by server and client, so "identical to
// the piaster" holds by construction: one function, one input, one output.
// The pieces that were inline in components (the record projection, the POS
// suggestion builder, the "sales with a customer" count) were moved here
// verbatim.

import { buildCustomerAggregatesGeneric, type CustomerAggregate } from "@/lib/customers";
import type { Sale } from "@/lib/types";

export interface CustomerSaleRecord {
  id: string;
  invoiceId?: string;
  productId: string;
  productName: string;
  category: string;
  totalPrice: number;
  saleDate: Date;
  isReturned: boolean;
  customerName?: string;
  customerPhone?: string;
  paymentMethod?: string;
  isPaid?: boolean;
  amountPaid?: number;
}

/** Moved verbatim from hooks/useCustomersData.ts (toRecord). Note: no
 *  `quantitySold`, so the top category counts lines — unchanged behaviour. */
export function toCustomerRecord(s: Sale): CustomerSaleRecord {
  return {
    id: s.id,
    invoiceId: s.invoiceId,
    productId: s.productId,
    productName: s.productName,
    category: s.category,
    totalPrice: s.totalPrice,
    saleDate: s.saleDate,
    isReturned: s.isReturned,
    customerName: s.customerName,
    customerPhone: s.customerPhone,
    paymentMethod: s.paymentMethod,
    isPaid: s.isPaid,
    amountPaid: s.amountPaid,
  };
}

/** The grouping key every customer consumer uses (aggregates, row lines). */
export function customerKeyOf(s: { customerName?: string; customerPhone?: string }): string {
  const name = (s.customerName || "").trim();
  const phone = (s.customerPhone || "").trim();
  return phone || `name:${name.toLowerCase()}`;
}

/** Moved verbatim from app/customers/page.tsx (salesWithCustomer). */
export function countSalesWithCustomer(records: CustomerSaleRecord[]): number {
  return records.filter(
    (s) => !s.isReturned && ((s.customerName || "").trim() || (s.customerPhone || "").trim()),
  ).length;
}

export interface CustomerSuggestion {
  name: string;
  phone: string;
  invoiceCount?: number;
  lifetimeValue?: number;
}

/** Moved verbatim from components/sales/SaleForm.tsx (pastCustomers). */
export function buildCustomerSuggestions(records: CustomerSaleRecord[]): CustomerSuggestion[] {
  const map = new Map<
    string,
    {
      name: string;
      phone: string;
      lastVisit: number;
      invoiceIds: Set<string>;
      lifetimeValue: number;
    }
  >();
  for (const s of records) {
    if (s.isReturned) continue;
    const name = (s.customerName || "").trim();
    const phone = (s.customerPhone || "").trim();
    if (!name && !phone) continue;
    const key = phone || `name:${name.toLowerCase()}`;
    const cur =
      map.get(key) || {
        name,
        phone,
        lastVisit: s.saleDate.getTime(),
        invoiceIds: new Set<string>(),
        lifetimeValue: 0,
      };
    cur.lifetimeValue += s.totalPrice;
    if (s.invoiceId) cur.invoiceIds.add(s.invoiceId);
    const ts = s.saleDate.getTime();
    if (ts > cur.lastVisit) cur.lastVisit = ts;
    if (name && !cur.name) cur.name = name;
    if (phone && !cur.phone) cur.phone = phone;
    map.set(key, cur);
  }
  return Array.from(map.values())
    .map((v) => ({
      name: v.name,
      phone: v.phone,
      invoiceCount: v.invoiceIds.size,
      lifetimeValue: v.lifetimeValue,
    }))
    .sort((a, b) => (b.lifetimeValue || 0) - (a.lifetimeValue || 0));
}

// ── Wire format ─────────────────────────────────────────────────────────────
// Dates travel as ISO strings. `invoiceIds` (a Set — JSON would turn it into
// `{}`) is not sent: no consumer of a page aggregate reads it; invoiceCount
// and unpaidInvoiceCount, which were derived from it, are sent as numbers.

export type CustomerAggregateWire = Omit<
  CustomerAggregate,
  "invoiceIds" | "lastVisit" | "firstVisit" | "oldestUnpaidDate"
> & { lastVisit: string; firstVisit: string; oldestUnpaidDate?: string };

export function aggregateToWire(a: CustomerAggregate): CustomerAggregateWire {
  const { lastVisit, firstVisit, oldestUnpaidDate, ...withIds } = a;
  const rest: Omit<typeof withIds, "invoiceIds"> & { invoiceIds?: Set<string> } = { ...withIds };
  delete rest.invoiceIds; // a Set: not sent (see above)
  return {
    ...rest,
    lastVisit: lastVisit.toISOString(),
    firstVisit: firstVisit.toISOString(),
    ...(oldestUnpaidDate ? { oldestUnpaidDate: oldestUnpaidDate.toISOString() } : {}),
  };
}

export function aggregateFromWire(w: CustomerAggregateWire): CustomerAggregate {
  const { lastVisit, firstVisit, oldestUnpaidDate, ...rest } = w;
  return {
    ...rest,
    lastVisit: new Date(lastVisit),
    firstVisit: new Date(firstVisit),
    ...(oldestUnpaidDate ? { oldestUnpaidDate: new Date(oldestUnpaidDate) } : {}),
    invoiceIds: new Set<string>(),
  };
}

export interface CustomerSummaries {
  customers: CustomerAggregate[];
  suggestions: CustomerSuggestion[];
  salesWithCustomer: number;
}

/** What the server computes from the records (and what the browser used to). */
export function summarizeCustomerRecords(records: CustomerSaleRecord[]): CustomerSummaries {
  return {
    customers: buildCustomerAggregatesGeneric(records),
    suggestions: buildCustomerSuggestions(records),
    salesWithCustomer: countSalesWithCustomer(records),
  };
}
