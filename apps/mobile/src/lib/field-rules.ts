/**
 * Per-field rules for mobile forms, in one table so the tests can check them
 * against the server (apps/web/app/api/**) without loading a screen.
 *
 * Numbers use @/lib/number-field kinds; text maxima are the server's zod
 * `.max()`. Where the client is deliberately STRICTER than the server it is
 * marked "stricter (kept)" — undefined business rules stay with the server
 * (validation brief, decision 5).
 */
import type { NumberFieldRules } from "./number-field";

// ---- Products (POST /api/products, PATCH /api/products/[id], …/adjust) ----
export const PRODUCT = {
  NAME_MAX: 200,
  BRAND_MAX: 80,
  SKU_MAX: 80,
  /** stricter (kept): server min 0 — undefined rule 1. */
  createPrice: { kind: "money", min: 1 } as NumberFieldRules,
  createCost: { kind: "money", optional: true } as NumberFieldRules,
  /** stricter (kept): server int min 0 — undefined rule 2. */
  createQuantity: { kind: "integer", min: 1 } as NumberFieldRules,
  /** empty = server default 3. */
  createThreshold: { kind: "integer", optional: true } as NumberFieldRules,
  editPrice: { kind: "money" } as NumberFieldRules,
  editCost: { kind: "money" } as NumberFieldRules,
  editThreshold: { kind: "integer" } as NumberFieldRules,
  /** server: z.number().int() (signed, unbounded) — the client caps at int4. */
  stockDelta: { kind: "signedInteger", min: -2_147_483_647 } as NumberFieldRules,
} as const;

/** GET /api/v1/products?barcode= max 120; products.sku max 80. */
export const SCANNER_MANUAL_MAX = 120;

// ---- Inventory counts (PUT /api/inventory-counts/[id]/lines/[productId]) ----
export const COUNT = {
  countedQty: { kind: "integer", max: 1_000_000 } as NumberFieldRules,
} as const;

// ---- POS cart (POST /api/sales/cart) ----
export const POS = {
  /** options.amountPaidNow min 0 max 10_000_000; client also caps at the total. */
  PAID_NOW_MAX: 10_000_000,
  CUSTOMER_NAME_MAX: 120,
  CUSTOMER_PHONE_MAX: 40,
  NOTE_MAX: 500,
} as const;

/** Deferred sale "paid now": optional money, at most the sale total. */
export function paidNowRules(total: number): NumberFieldRules {
  return { kind: "money", optional: true, max: Math.min(Math.max(0, total), POS.PAID_NOW_MAX) };
}

/** POST /api/returns/batch `reason max500`. */
export const RETURN_REASON_MAX = 500;
