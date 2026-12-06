// POS / edit-sale / return input rules (input-validation pass).
//
// Pure: the forms keep what the person typed as strings and ask this module
// whether it is acceptable BEFORE anything reaches cart-math / the server.
// No financial math lives here — accepted values are passed through
// unchanged (decision 6). Limits mirror app/api/sales/cart/route.ts.

import { parseNumberField, type NumberFieldSpec } from "@/lib/forms/number-field";
import { isDateOnly } from "@/lib/forms/dates";
import { phoneIssue } from "@/lib/forms/phone";
import type { ValidationIssue } from "@/lib/forms/messages";

/** Server caps (sales/cart route). */
export const SALE_LIMITS = {
  pricePerUnitMax: 10_000_000,
  redeemPointsMax: 1_000_000,
  applyCreditMax: 1_000_000,
  amountPaidNowMax: 10_000_000,
  noteMax: 500,
  customerNameMax: 120,
  customerPhoneMax: 40,
  returnReasonMax: 500,
} as const;

export type Issue = ValidationIssue | null;

function issueOf(raw: string, spec: NumberFieldSpec): Issue {
  const r = parseNumberField(raw, spec);
  return r.ok ? null : { code: r.error, min: r.min, max: r.max, decimals: r.decimals };
}

/** Line quantity: whole number ≥ 1. The stock cap stays the form's own
 *  "max {n}" message (the existing rule). */
export const qtySpec: NumberFieldSpec = { kind: "integer", min: 1 };
export const qtyIssue = (raw: string): Issue => issueOf(raw, qtySpec);

/** Unit price: money. The POS keeps its ≥ 1 client minimum (stricter than
 *  the server's ≥ 0 — undefined business rule 1; decision 5). */
export const priceSpec: NumberFieldSpec = { kind: "money", min: 1, max: SALE_LIMITS.pricePerUnitMax };
export const priceIssue = (raw: string): Issue => issueOf(raw, priceSpec);

/** Line / order discount: % is 0–100 (server rejects > 100 now); fixed is
 *  money ≤ what it discounts (the old HTML max). Empty = no discount. */
export function discountSpec(type: "percentage" | "fixed", fixedMax: number): NumberFieldSpec {
  return type === "percentage"
    ? { kind: "percent", optional: true }
    : { kind: "money", optional: true, max: Math.max(0, fixedMax) };
}
export function discountIssue(raw: string, type: "percentage" | "fixed", fixedMax: number): Issue {
  return issueOf(raw, discountSpec(type, fixedMax));
}

/** Loyalty: points are whole numbers ≤ the wallet (no silent floor). */
export function redeemPointsSpec(walletPoints: number): NumberFieldSpec {
  return { kind: "integer", optional: true, max: Math.min(Math.max(0, walletPoints), SALE_LIMITS.redeemPointsMax) };
}
export function applyCreditSpec(walletCredit: number): NumberFieldSpec {
  return { kind: "money", optional: true, max: Math.min(Math.max(0, walletCredit), SALE_LIMITS.applyCreditMax) };
}

/** Deferred sale: paid now ≤ the total (an error, not a silent clamp). */
export function paidNowSpec(total: number): NumberFieldSpec {
  return { kind: "money", optional: true, max: Math.min(Math.max(0, total), SALE_LIMITS.amountPaidNowMax) };
}

/** Customer phone: Egyptian mobile or empty (the server would silently
 *  drop an invalid one — undefined rule 13 — so the form says so first). */
export function customerPhoneIssue(raw: string): Issue {
  if (raw.trim().length > SALE_LIMITS.customerPhoneMax) return { code: "TOO_LONG", max: SALE_LIMITS.customerPhoneMax };
  const p = phoneIssue(raw);
  return p ? { code: p } : null;
}

export function textMaxIssue(raw: string, max: number): Issue {
  return raw.length > max ? { code: "TOO_LONG", max } : null;
}

export type DateIssue = "INVALID_DATE" | "FUTURE_DATE" | "TOO_EARLY" | null;

/** Back-dated sale day: a real calendar day, not after the local today and
 *  not before `min` (2 days back without backdate_sales). */
export function customDateIssue(value: string, today: string, min?: string): DateIssue {
  if (!isDateOnly(value)) return "INVALID_DATE";
  if (value > today) return "FUTURE_DATE";
  if (min && value < min) return "TOO_EARLY";
  return null;
}

/** Server field path → POS field key (null = shown as the form message). */
export function saleFieldForPath(path: string): string | null {
  const m = /^options\.(\w+)$/.exec(path);
  if (m) {
    switch (m[1]) {
      case "note":
      case "customerName":
      case "customerPhone":
      case "customDate":
      case "redeemPoints":
      case "amountPaidNow":
        return m[1];
      case "applyCreditEgp":
        return "applyCredit";
      case "orderDiscountValue":
        return "orderDiscount";
      default:
        return null;
    }
  }
  return null;
}

/** Edit-sale modal: numeric fields + server paths. */
export function editSaleFieldForPath(path: string): string | null {
  switch (path) {
    case "quantitySold":
      return "quantity";
    case "pricePerUnit":
      return "price";
    case "discountValue":
      return "discount";
    case "saleDate":
      return "date";
    case "note":
      return "note";
    default:
      return null;
  }
}
