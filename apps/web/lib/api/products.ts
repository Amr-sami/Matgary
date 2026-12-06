// Client-side wrappers around the product API. Imported by inventory and
// other product-mutating UI. Keeps the same function names the legacy
// firestore.ts exposed so callers only need to flip the import path.

import { apiErrorFromResponse } from "@/lib/forms/api-error";
import { MONEY_STORAGE_MAX } from "@/lib/forms/number-field";
import type { Product } from "@/lib/types";

export interface BulkUpdate {
  type:
    | "addTag"
    | "pricePercent"
    | "category"
    | "supplier"
    | "location"
    | "gender"; // ignored — gender is now a category attribute, not a column
  value: string | number;
}

async function jsonFetch(url: string, init?: RequestInit) {
  const res = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  // VALIDATION_ERROR / INVALID_JSON → the server's localised `message`;
  // legacy bodies → their `error` (unchanged). `fields` ride on the error.
  if (!res.ok) throw await apiErrorFromResponse(res);
  return res.status === 204 ? null : res.json();
}

export async function deleteProduct(productId: string): Promise<void> {
  await jsonFetch(`/api/products/${productId}`, { method: "DELETE" });
}

export interface CreateProductInput {
  name: string;
  categoryId: string;
  brand?: string;
  quantity: number;
  price: number;
  costPrice?: number;
  lowStockThreshold?: number;
  sku?: string;
}

/** POST /api/products. Returns the new product id. */
export async function createProduct(
  input: CreateProductInput,
): Promise<{ id: string }> {
  const res = (await jsonFetch("/api/products", {
    method: "POST",
    body: JSON.stringify(input),
  })) as { id: string };
  return res;
}

export interface UpdateProductInput {
  name?: string;
  brand?: string | null;
  quantity?: number;
  price?: number;
  costPrice?: number | null;
  lowStockThreshold?: number;
  sku?: string | null;
  tags?: string[];
  supplier?: string | null;
  supplierId?: string | null;
  location?: string | null;
  categoryId?: string;
}

export async function updateProduct(
  productId: string,
  patch: UpdateProductInput,
): Promise<void> {
  await jsonFetch(`/api/products/${productId}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function bulkDeleteProducts(productIds: string[]): Promise<void> {
  if (productIds.length === 0) return;
  await jsonFetch("/api/products/bulk", {
    method: "DELETE",
    body: JSON.stringify({ ids: productIds }),
  });
}

export async function adjustProductQuantity(
  productId: string,
  delta: number,
): Promise<number> {
  const json = await jsonFetch(`/api/products/${productId}/adjust`, {
    method: "POST",
    body: JSON.stringify({ delta }),
  });
  return json.newQuantity;
}

// ---- Bulk percentage price change ------------------------------------------
//
// Was: `Math.max(0, Math.round(price * (1 + pct/100)))` — silently rounded every
// result to a WHOLE pound and floored anything below 0 at 0. Neither rule was
// defined by the owner (validation inventory §1 / undefined rule 5), so the
// change is now exact to the piaster: integer piaster arithmetic (BigInt, no
// float drift), rounded half-up to the nearest piaster, and a change that
// would make any selected price negative or exceed the numeric(12,2) ceiling
// is refused for the whole selection.

export type PricePercentFailure = "NOT_A_NUMBER" | "TOO_MANY_DECIMALS" | "NEGATIVE" | "TOO_LARGE";

export class PricePercentError extends Error {
  readonly reason: PricePercentFailure;
  readonly productId: string | undefined;
  constructor(reason: PricePercentFailure, productId?: string) {
    super(reason);
    this.name = "PricePercentError";
    this.reason = reason;
    this.productId = productId;
  }
}

/** Whole piasters of a stored 2-dp EGP amount. */
function toPiasters(egp: number): bigint {
  return BigInt(Math.round(egp * 100));
}

/**
 * New price after a signed percentage change (≤ 2 decimals), half-up to the
 * piaster. Returns the failure code instead of clamping.
 */
export function applyPricePercent(
  price: number,
  percent: number,
): { ok: true; price: number } | { ok: false; reason: PricePercentFailure } {
  if (!Number.isFinite(price) || !Number.isFinite(percent)) return { ok: false, reason: "NOT_A_NUMBER" };
  const hundredths = Math.round(percent * 100);
  if (Math.abs(hundredths - percent * 100) > 1e-6) return { ok: false, reason: "TOO_MANY_DECIMALS" };
  const numerator = toPiasters(price) * (BigInt(10000) + BigInt(hundredths));
  if (numerator < BigInt(0)) return { ok: false, reason: "NEGATIVE" };
  const piasters = (numerator + BigInt(5000)) / BigInt(10000); // half-up, numerator ≥ 0
  if (piasters > toPiasters(MONEY_STORAGE_MAX)) return { ok: false, reason: "TOO_LARGE" };
  return { ok: true, price: Number(piasters) / 100 };
}

/** Plan a bulk percentage change; all-or-nothing. */
export function planPricePercent(
  products: Pick<Product, "id" | "price">[],
  percent: number,
):
  | { ok: true; updates: { id: string; price: number }[] }
  | { ok: false; reason: PricePercentFailure; productId?: string } {
  const updates: { id: string; price: number }[] = [];
  for (const p of products) {
    const r = applyPricePercent(p.price, percent);
    if (!r.ok) return { ok: false, reason: r.reason, productId: p.id };
    updates.push({ id: p.id, price: r.price });
  }
  return { ok: true, updates };
}

/**
 * Pre-Phase-2 callers passed (productSlice[], BulkUpdate). We translate to
 * the new bulk endpoint, then ignore actions that no longer have meaning
 * (e.g. gender — moved to category attributes).
 */
export async function bulkUpdateProducts(
  productsSlice: Pick<Product, "id" | "price" | "tags">[],
  update: BulkUpdate,
): Promise<void> {
  const ids = productsSlice.map((p) => p.id);
  if (ids.length === 0) return;

  switch (update.type) {
    case "supplier":
    case "location":
      await jsonFetch("/api/products/bulk", {
        method: "PATCH",
        body: JSON.stringify({
          ids,
          patch: { [update.type]: String(update.value) },
        }),
      });
      return;
    case "addTag": {
      // Iterate to preserve the existing tags + add the new one.
      // (The bulk endpoint's tags field replaces, not appends — server-side
      // helper does the merge atomically when invoked one-by-one.)
      const tag = String(update.value);
      for (const p of productsSlice) {
        const next = Array.from(new Set([...(p.tags || []), tag])).filter(Boolean);
        await jsonFetch(`/api/products/${p.id}`, {
          method: "PATCH",
          body: JSON.stringify({ tags: next }),
        });
      }
      return;
    }
    case "pricePercent": {
      // Every new price is computed and checked BEFORE the first PATCH, so
      // an impossible change never leaves the catalogue half-updated.
      const plan = planPricePercent(productsSlice, Number(update.value));
      if (!plan.ok) throw new PricePercentError(plan.reason, plan.productId);
      for (const u of plan.updates) {
        await jsonFetch(`/api/products/${u.id}`, {
          method: "PATCH",
          body: JSON.stringify({ price: u.price }),
        });
      }
      return;
    }
    case "category":
      // categoryId change isn't covered by the bulk patch endpoint (it has
      // attribute-snapshot side effects). Hit the per-id endpoint via a
      // dedicated bulk-change route in a future patch — for now no-op so
      // existing UI doesn't crash.
      return;
    case "gender":
      // Phase 2: gender is no longer a product column. UI for this action
      // will be removed in Phase 4 (settings UI) — silently accept it for now.
      return;
  }
}

/**
 * Bulk-add path used by CSV import. POSTs each row through the create
 * endpoint sequentially; the API enforces tenant scoping + validation.
 */
export async function bulkAddProducts(
  rows: Array<{
    name: string;
    categoryId: string;
    brand?: string;
    quantity: number;
    price: number;
    costPrice?: number;
    lowStockThreshold?: number;
    sku?: string;
    tags?: string[];
    supplier?: string;
    location?: string;
    attributeValueIds?: string[];
  }>,
): Promise<number> {
  let added = 0;
  for (const row of rows) {
    await jsonFetch("/api/products", {
      method: "POST",
      body: JSON.stringify({
        ...row,
        lowStockThreshold: row.lowStockThreshold ?? 3,
      }),
    });
    added++;
  }
  return added;
}
