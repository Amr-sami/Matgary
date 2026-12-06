"use client";

import { useCallback, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getCustomerPageData } from "@/lib/api/sales";
import type { Sale } from "@/lib/types";

/**
 * Customer-page projection of the sales list. After Wave 2, this hook
 * just wraps `useSales` so two co-mounted consumers share one network
 * request via TanStack Query's in-flight dedup.
 *
 * Previously this hook fetched /api/sales independently and reimplemented
 * its own visibilitychange/focus refetch loop. That's now centralised in
 * the QueryProvider (`refetchOnReconnect: true`) plus the regular
 * `staleTime: 0` on the sales query — invalidating on focus is a
 * one-line useEffect on the call site if a page truly needs it.
 */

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

export function useCustomersData() {
  // Only customer-bearing lines plus two server-side diagnostics — not the
  // whole sales history (audit 2026-12, A5/W2). The "sales" prefix keeps it
  // in every existing invalidateQueries({ queryKey: ["sales"] }) after a sale,
  // return or settlement.
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: CUSTOMER_RECORDS_KEY,
    queryFn: getCustomerPageData,
    staleTime: 30_000,
    gcTime: 5 * 60_000,
  });

  const records = useMemo<CustomerSaleRecord[]>(
    () => (query.data?.records ?? []).map(toRecord),
    [query.data],
  );
  const latestSale = useMemo<CustomerSaleRecord | undefined>(
    () => (query.data?.latestSale ? toRecord(query.data.latestSale) : undefined),
    [query.data],
  );

  const refresh = useCallback(async () => {
    await qc.invalidateQueries({ queryKey: CUSTOMER_RECORDS_KEY });
  }, [qc]);

  return {
    records,
    /** Non-returned sales, walk-ins included (diagnostic banner). */
    totalActiveSales: query.data?.totalActiveSales ?? 0,
    /** Newest non-returned sale (diagnostic banner). */
    latestSale,
    loading: query.isLoading,
    refresh,
  };
}

const CUSTOMER_RECORDS_KEY = ["sales", "customer-records"] as const;

function toRecord(s: Sale): CustomerSaleRecord {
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
