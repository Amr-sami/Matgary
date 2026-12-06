// The one place that decides what the offline POS snapshot contains. Both the
// /api/pos/bootstrap route (server) and the web POS (client, from the product
// list it already holds — audit 2026-12 follow-up) build it here, so the two
// can never drift apart. Pure: no server-only or client-only imports.

import type { CategoryDescriptor, Product } from "@/lib/types";

export interface SnapshotProduct {
  id: string;
  name: string;
  brand: string | null;
  price: number;
  quantity: number;
  sku: string | null;
  categoryId: string;
  attributes: Record<string, string>;
}

export interface SnapshotCategory {
  id: string;
  key: string;
  label: string;
  icon: string | null;
}

export interface PosSnapshot {
  branch: { id: string; name: string };
  fetchedAt: number;
  products: SnapshotProduct[];
  categories: SnapshotCategory[];
}

/** `attributes` is typed optional on Product but listProducts always sets it;
 *  kept as-is (no `?? {}`) so the output matches the route byte for byte. */
export function toSnapshotProduct(p: Product): SnapshotProduct {
  return {
    id: p.id,
    name: p.name,
    brand: p.brand ?? null,
    price: p.price,
    quantity: p.quantity,
    sku: p.sku ?? null,
    categoryId: p.category, // schema stores categoryId in the `category` field
    attributes: p.attributes as Record<string, string>,
  };
}

export function toSnapshotCategory(c: CategoryDescriptor): SnapshotCategory {
  return { id: c.id, key: c.key, label: c.label, icon: c.icon };
}

export function buildPosSnapshot(input: {
  branch: { id: string; name: string };
  fetchedAt: number;
  products: Product[];
  categories: CategoryDescriptor[];
}): PosSnapshot {
  return {
    branch: { id: input.branch.id, name: input.branch.name },
    fetchedAt: input.fetchedAt,
    products: input.products.map(toSnapshotProduct),
    categories: input.categories.map(toSnapshotCategory),
  };
}
