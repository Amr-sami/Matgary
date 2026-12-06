"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import type { Product } from "@/lib/types";

interface ProductRowApi extends Omit<Product, "createdAt" | "updatedAt"> {
  createdAt: string;
  updatedAt: string;
}

function reviveProduct(p: ProductRowApi): Product {
  return {
    ...p,
    createdAt: new Date(p.createdAt),
    updatedAt: new Date(p.updatedAt),
  };
}

/** Shared key — every co-mounted consumer uses the same one so
 *  TanStack Query dedupes their fetches into a single network call. */
const PRODUCTS_QUERY_KEY = ["products"] as const;

/** Last ETag the server sent for the list currently in the query cache.
 *  Module-level (one product list per tab); cleared whenever the cache
 *  holds nothing, so a 304 can never be answered without data to reuse. */
let lastEtag: string | null = null;
/** Tests only. */
export function __resetProductsEtag() {
  lastEtag = null;
}

/** Exported for tests only. */
export async function fetchProducts(previous: Product[] | undefined): Promise<Product[]> {
  // Always fresh on the WIRE: product.quantity changes on every sale,
  // so we keep `cache: "no-store"` on the underlying fetch. TanStack
  // Query's in-memory cache still dedupes co-mounted consumers; the
  // staleTime below controls when fresh data is required.
  //
  // Audit 2026-12 follow-up: when we already hold a list, send its ETag.
  // The server hashes the exact bytes it would send and answers 304 only
  // if they are identical, so reusing `previous` is never stale.
  const etag = previous ? lastEtag : null;
  const res = await fetch("/api/products", {
    cache: "no-store",
    headers: etag ? { "if-none-match": etag } : undefined,
  });
  if (res.status === 304 && previous) return previous;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json: { data: ProductRowApi[] } = await res.json();
  lastEtag = res.headers.get("etag");
  return json.data.map(reviveProduct);
}

export function useProducts() {
  const qc = useQueryClient();

  const query = useQuery<Product[]>({
    queryKey: PRODUCTS_QUERY_KEY,
    queryFn: () => fetchProducts(qc.getQueryData<Product[]>(PRODUCTS_QUERY_KEY)),
    // 30 s wide enough to absorb the Suspense + child-component mount
    // cascade on /sales and /inventory (7 co-mounted consumers without
    // dedup before). Sale flow explicitly invalidates after each cart
    // submit, so the cashier never sees a stale quantity.
    staleTime: 30_000,
    gcTime: 5 * 60_000,
  });

  const refresh = useCallback(async (): Promise<Product[]> => {
    const fresh = await qc.fetchQuery<Product[]>({
      queryKey: PRODUCTS_QUERY_KEY,
      queryFn: () => fetchProducts(qc.getQueryData<Product[]>(PRODUCTS_QUERY_KEY)),
      staleTime: 0,
    });
    return fresh;
  }, [qc]);

  return {
    products: query.data ?? [],
    loading: query.isPending,
    /** When the list was last confirmed with the server (ms epoch); 0 = never. */
    dataUpdatedAt: query.dataUpdatedAt,
    /** Failed attempts of the current fetch (TanStack retries before `error`). */
    failureCount: query.failureCount,
    error: query.error ? query.error.message : null,
    refresh,
  };
}
