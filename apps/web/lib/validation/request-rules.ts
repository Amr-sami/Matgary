// Server-side request rules built on the shared zod blocks
// (lib/validation/schemas.ts). Only input-format / storage safety lives here;
// business rules stay in the routes and repos.

import { z } from "zod";
import { normalizeNumberText } from "@matgary/domain/validation/number-input";
import { MONEY_STORAGE_MAX, zMoney } from "@/lib/validation/schemas";

/** Percentage discounts are 0–100. The cart maths caps anything above 100
 *  silently (packages/domain money/cart-math.ts); the request is now refused
 *  instead. The result for 0–100 is unchanged. */
export const PERCENT_DISCOUNT_MAX = 100;

/**
 * superRefine for an object holding a discount type + value pair: a
 * "percentage" value above 100 is TOO_LARGE on the value's path.
 */
export function capPercentDiscount<T extends Record<string, unknown>>(typeKey: keyof T & string, valueKey: keyof T & string) {
  return (v: T, ctx: z.RefinementCtx) => {
    const value = v[valueKey];
    if (v[typeKey] === "percentage" && typeof value === "number" && value > PERCENT_DISCOUNT_MAX) {
      ctx.addIssue({
        code: "custom",
        path: [valueKey],
        message: "TOO_LARGE",
        params: { code: "TOO_LARGE", max: PERCENT_DISCOUNT_MAX },
      });
    }
  };
}

/** Signed EGP adjustment (customer credit, payroll adjustment): ≤ 2 decimals,
 *  within ± the numeric(12,2) ceiling, never 0. */
export function zSignedMoneyNonZero() {
  return zMoney({ allowNegative: true, min: -MONEY_STORAGE_MAX, max: MONEY_STORAGE_MAX }).refine((v) => v !== 0, {
    message: "INVALID",
    params: { code: "INVALID" },
  });
}

/**
 * A digits-only code (TOTP, e-mail OTP). Arabic-Indic / Persian digits are
 * folded and spaces / dashes / bidi marks dropped BEFORE the format check, so
 * a code typed on an Arabic keypad verifies like its Latin twin. Letters are
 * kept (the schema's ^\d{6}$ still rejects them). Non-strings pass through.
 */
export function foldDigitCode(raw: unknown): unknown {
  return typeof raw === "string" ? normalizeNumberText(raw).replace(/[-+]/g, "") : raw;
}

/**
 * Like foldDigitCode, but only when the result is all digits: a recovery code
 * such as "ab12c-3d4e5" goes through the same field as a TOTP and must reach
 * the recovery check untouched.
 */
export function foldDigitCodeIfNumeric(raw: unknown): unknown {
  const folded = foldDigitCode(raw);
  return typeof folded === "string" && /^\d+$/.test(folded) ? folded : raw;
}
