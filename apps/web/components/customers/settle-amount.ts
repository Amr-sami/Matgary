// Settlement amount rules shared by the customer and invoice settle modals
// (input-validation pass). The typed string goes through the shared domain
// parser: Arabic/Persian digits accepted, ≤ 2 decimals, never clamped. The
// server cap is 10,000,000 (POST /api/sales/settle `amount positive max`).
// Paying more than the balance stays a client-side error (existing rule).

import type { NumberFieldSpec } from "@/lib/forms/number-field";
import { parseNumberField } from "@/lib/forms/number-field";

export const SETTLE_AMOUNT_MAX = 10_000_000;

export const SETTLE_AMOUNT_SPEC: NumberFieldSpec = { kind: "money", min: 0.01, max: SETTLE_AMOUNT_MAX };

export type SettleAmountCheck =
  | { ok: true; amount: number }
  | { ok: false; reason: "parse"; empty: boolean }
  | { ok: false; reason: "overpay"; amount: number };

export function checkSettleAmount(raw: string, balance: number): SettleAmountCheck {
  const r = parseNumberField(raw, SETTLE_AMOUNT_SPEC);
  if (!r.ok) return { ok: false, reason: "parse", empty: r.error === "REQUIRED" };
  const amount = r.value as number;
  // Compare in piasters so 0.1 + 0.2 style float noise in the balance
  // never blocks paying exactly the balance shown.
  if (Math.round(amount * 100) > Math.round(balance * 100)) return { ok: false, reason: "overpay", amount };
  return { ok: true, amount };
}

/** Prefill text for "pay all": the balance at piaster precision. */
export function amountToField(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "";
  return String(Math.round(n * 100) / 100);
}
