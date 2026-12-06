/**
 * Per-field rules for mobile forms, in one table so the tests can check them
 * against the server (apps/web/app/api/**) without loading a screen.
 *
 * Numbers use @/lib/number-field kinds; text maxima are the server's zod
 * `.max()`. Where the client is deliberately STRICTER than the server it is
 * marked "stricter (kept)" — undefined business rules stay with the server
 * (validation brief, decision 5).
 */
import { normalizeDigitCode as normalizeDigitsForCode } from "@matgary/domain/validation/number-input";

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

// ---- Customer settle / partial pay (POST /api/sales/settle) ----
/**
 * `amount positive max 10_000_000` (≥ 0.01). The sheets keep their explicit,
 * announced clamp to the balance ("we won't credit the excess").
 */
export const SETTLE_AMOUNT: NumberFieldRules = { kind: "money", min: 0.01, max: 10_000_000 };

// ---- Suppliers (POST/PATCH /api/suppliers) — phone stays free text (rule 14) ----
export const SUPPLIER = {
  NAME_MAX: 120,
  PHONE_MAX: 40,
  EMAIL_MAX: 120,
  ADDRESS_MAX: 255,
  NOTES_MAX: 2000,
} as const;

// ---- Expenses (POST /api/expenses: title 1–200, amount min 0, note ≤ 500) ----
export const EXPENSE = {
  TITLE_MAX: 200,
  NOTE_MAX: 500,
  REFERENCE_MAX: 80,
  DESCRIPTION_MAX: 500,
  /**
   * stricter (kept): the server accepts 0; the mobile expense / supplier-pay
   * / money-movement sheets already required > 0 — undefined rule 6.
   */
  amount: { kind: "money", min: 0.01 } as NumberFieldRules,
} as const;

// ---- Purchase orders (POST /api/purchase-orders) ----
export const PURCHASE = {
  LINE_NAME_MAX: 200,
  NOTES_MAX: 2000,
  /** Server `quantity int min1` (DB CHECK > 0) — adopted (client allowed 0). */
  quantity: { kind: "integer", min: 1 } as NumberFieldRules,
  /** `unitCost min0`, numeric(14,2). */
  unitCost: { kind: "money" } as NumberFieldRules,
} as const;


// ---- Team (POST /api/team, PATCH /api/team/[userId]) ----
export const TEAM = {
  USERNAME_MAX: 40,
  DISPLAY_NAME_MAX: 80,
  PASSWORD_MAX: 128,
  /** phone max 40 → normalizeEgyptPhone or null (silently) — checked inline. */
  PHONE_MAX: 40,
  /** Owner decision: no national-ID validator, only the server's max 40. */
  NATIONAL_ID_MAX: 40,
  ADDRESS_MAX: 255,
} as const;

// ---- Compensation (POST /api/team/[userId]/compensation) ----
export const COMPENSATION = {
  /** nonnegative, numeric(12,2); the sheet already required > 0 (kept). */
  salary: { kind: "money", min: 0.01 } as NumberFieldRules,
  /**
   * standard monthly hours: numeric(6,2), server `nonnegative` (no max).
   * Integer vs decimal is undefined rule 19 — the storage format (2 dp,
   * ≤ 9999.99) is all that is checked; the keypad now allows a decimal.
   */
  standardHours: { kind: "decimal", decimals: 2, max: 9999.99, optional: true } as NumberFieldRules,
} as const;

// ---- Payroll adjustment (POST /api/payroll/adjustments) ----
export const PAYROLL = {
  /**
   * Server: `amount finite` for any kind — the sign rule is undefined (10).
   * The mobile sheet already derives the sign from bonus/deduction and sends
   * |amount|, so the field is a magnitude: money, ≠ 0, 2 decimals, ceiling.
   */
  adjustment: { kind: "money", min: 0.01 } as NumberFieldRules,
  REASON_MAX: 500,
} as const;

/** POST/PATCH /api/tasks: title 1–200, description ≤ 2000. */
export const TASK = { TITLE_MAX: 200, DESCRIPTION_MAX: 2000 } as const;

// ---- Store settings (PATCH /api/settings) ----
/** Loyalty rates: numeric(8,4), server 0–100 / 0–1000, ≤ 4 decimals. */
export function loyaltyRateRules(max: number): NumberFieldRules {
  return { kind: "decimal", decimals: 4, min: 0, max };
}

// ---- Auth / account ----
export const AUTH = {
  /** /api/v1/auth/login identifier 3–200, password 1–200. */
  IDENTIFIER_MAX: 200,
  LOGIN_PASSWORD_MAX: 200,
  /** Tenant passwords 8–128 (signup, reset, change, team). */
  PASSWORD_MAX: 128,
  /** create-account storeName 1–80. */
  STORE_NAME_MAX: 80,
  EMAIL_MAX: 200,
  /** 2FA delete confirm slug 1–80. */
  CONFIRM_SLUG_MAX: 80,
  OTP_LENGTH: 6,
} as const;

/** TOTP / OTP typing: Arabic/Persian digits folded, never deleted; 6 max. */
export function otpTyping(raw: string): string {
  let out = "";
  const s = normalizeDigitsForCode(raw);
  for (let i = 0; i < s.length && out.length < AUTH.OTP_LENGTH; i++) out += s[i];
  return out;
}
