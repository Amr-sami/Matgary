// Product form rules shared by the add-product wizard and the edit modal
// (input-validation pass). Text limits mirror the server zod in
// app/api/products/route.ts and app/api/products/[id]/route.ts.
//
// Client minimums STRICTER than the server are kept on purpose (decision 5;
// undefined business rules 1–3 stay with the owner):
//  - add product: price ≥ 1 (server ≥ 0), opening stock ≥ 1 (server ≥ 0),
//    low-stock threshold ≥ 1 (server ≥ 0);
//  - edit product: threshold ≥ 1 (server ≥ 0); price / stock ≥ 0 as the server.

import { parseNumberField, type NumberFieldSpec, type NumberParse } from "@/lib/forms/number-field";

export const PRODUCT_TEXT_MAX = {
  name: 200,
  brand: 80,
  sku: 80,
  location: 120,
  supplier: 120,
  tag: 40,
} as const;

export const ADD_PRODUCT_SPECS = {
  price: { kind: "money", min: 1 },
  costPrice: { kind: "money", optional: true },
  quantity: { kind: "integer", min: 1 },
  lowStockThreshold: { kind: "integer", min: 1 },
} as const satisfies Record<string, NumberFieldSpec>;

export const EDIT_PRODUCT_SPECS = {
  price: { kind: "money", min: 0 },
  costPrice: { kind: "money", optional: true },
  quantity: { kind: "integer", min: 0 },
  lowStockThreshold: { kind: "integer", min: 1 },
} as const satisfies Record<string, NumberFieldSpec>;

export type ProductNumberField = keyof typeof ADD_PRODUCT_SPECS;

export interface ProductNumberDraft {
  price: string;
  costPrice: string;
  quantity: string;
  lowStockThreshold: string;
}

export interface ProductNumbers {
  price: number;
  costPrice: number | null;
  quantity: number;
  lowStockThreshold: number;
}

/** Parse the four number fields; `values` only when all are valid. */
export function parseProductNumbers(
  draft: ProductNumberDraft,
  specs: Record<ProductNumberField, NumberFieldSpec>,
): { ok: true; values: ProductNumbers } | { ok: false; errors: Partial<Record<ProductNumberField, NumberParse>> } {
  const errors: Partial<Record<ProductNumberField, NumberParse>> = {};
  const out: Partial<Record<ProductNumberField, number | null>> = {};
  for (const k of Object.keys(specs) as ProductNumberField[]) {
    const r = parseNumberField(draft[k], specs[k]);
    if (r.ok) out[k] = r.value;
    else errors[k] = r;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    values: {
      price: out.price as number,
      costPrice: (out.costPrice ?? null) as number | null,
      quantity: out.quantity as number,
      lowStockThreshold: out.lowStockThreshold as number,
    },
  };
}

/** Comma-separated tags (ASCII or Arabic comma), trimmed, empties dropped. */
export function splitTags(raw: string): string[] {
  return raw
    .split(/[,،]/)
    .map((t) => t.trim())
    .filter(Boolean);
}

/** The first tag longer than the server's per-tag limit, if any. */
export function overlongTag(raw: string): string | null {
  return splitTags(raw).find((t) => t.length > PRODUCT_TEXT_MAX.tag) ?? null;
}
