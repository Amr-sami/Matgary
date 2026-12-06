"use client";

import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getCustomerLines, getCustomerSummaries } from "@/lib/api/sales";

export type { CustomerSaleRecord } from "@/lib/customer-page-model";

/**
 * Customer summaries for the customers page and the POS autocomplete.
 *
 * Audit 2026-12 follow-up: the server now runs the aggregation the browser
 * used to run (same functions, same records — lib/customer-page-model.ts)
 * and sends per-customer results instead of every customer-bearing sales
 * line (11.7 MB → well under 1 MB for a 2k-customer store). A customer's
 * lines load on demand with useCustomerLines when their row is expanded.
 *
 * Both keys start with "sales", so every existing
 * invalidateQueries({ queryKey: ["sales"] }) after a sale, return or
 * settlement refreshes them, exactly as before.
 */
const CUSTOMER_RECORDS_KEY = ["sales", "customer-records"] as const;

export function useCustomersData() {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: [...CUSTOMER_RECORDS_KEY, "summary"],
    queryFn: getCustomerSummaries,
    staleTime: 30_000,
    gcTime: 5 * 60_000,
  });

  const refresh = useCallback(async () => {
    await qc.invalidateQueries({ queryKey: CUSTOMER_RECORDS_KEY });
  }, [qc]);

  return {
    /** Per-customer aggregates (buildCustomerAggregatesGeneric). */
    customers: query.data?.customers ?? EMPTY,
    /** POS name/phone autocomplete entries. */
    suggestions: query.data?.suggestions ?? EMPTY_SUGGESTIONS,
    /** Non-returned lines that carry a customer name or phone. */
    salesWithCustomer: query.data?.salesWithCustomer ?? 0,
    /** Non-returned sales, walk-ins included (diagnostic banner). */
    totalActiveSales: query.data?.totalActiveSales ?? 0,
    /** Newest non-returned sale (diagnostic banner). */
    latestSale: query.data?.latestSale ?? undefined,
    loading: query.isLoading,
    refresh,
  };
}

/** One customer's non-returned lines, newest first; fetched only when enabled. */
export function useCustomerLines(key: string, enabled: boolean) {
  const query = useQuery({
    queryKey: [...CUSTOMER_RECORDS_KEY, "lines", key],
    queryFn: () => getCustomerLines(key),
    enabled,
    staleTime: 30_000,
    gcTime: 5 * 60_000,
  });
  return { lines: query.data ?? EMPTY_LINES, loading: query.isLoading };
}

const EMPTY: never[] = [];
const EMPTY_SUGGESTIONS: never[] = [];
const EMPTY_LINES: never[] = [];
