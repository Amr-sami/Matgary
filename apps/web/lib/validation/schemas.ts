// Shared zod building blocks for request bodies. Every number a person typed
// goes through @matgary/domain/validation/number-input, the same parser the
// web and mobile forms use, so client and server agree on Arabic digits,
// separators, decimals and limits.
//
// The schemas accept a JSON number or a string (a form may post either) and
// output a plain JS number. A rejected value carries a stable `code` in the
// issue params ("TOO_MANY_DECIMALS", "TOO_LARGE", …) that
// lib/api/validation.ts turns into the field-level error body.
//
// Limits: when a caller passes no max, the storage ceiling applies
// (numeric(12,2) / int4) so an oversized value is a 400, not a Postgres 500.
// Business minimums/maximums stay where the route defines them.

import { z } from "zod";
import {
  INT4_MAX,
  MONEY_STORAGE_MAX,
  parseIntegerInput,
  parseMoneyInput,
  parseNumberInput,
  parsePercentInput,
  type NumberParse,
} from "@matgary/domain/validation/number-input";

export { INT4_MAX, MONEY_STORAGE_MAX };

interface Bounds {
  min?: number;
  max?: number;
  allowNegative?: boolean;
}

function fromParser(parse: (raw: unknown) => NumberParse) {
  return z.union([z.number(), z.string().max(64)]).transform((raw, ctx) => {
    const r = parse(raw);
    if (r.ok) return r.value as number;
    ctx.addIssue({
      code: "custom",
      message: r.error,
      params: { code: r.error, min: r.min, max: r.max, decimals: r.decimals },
    });
    return z.NEVER;
  });
}

/** EGP amount: ≤ 2 decimals, ≥ 0 unless allowNegative, ≤ max (default: storage ceiling). */
export function zMoney(b: Bounds = {}) {
  return fromParser((raw) => parseMoneyInput(raw, b));
}

/** Whole number (quantity, threshold, points, days): ≥ 0 unless allowNegative. */
export function zInt(b: Bounds = {}) {
  return fromParser((raw) => parseIntegerInput(raw, b));
}

/** Percentage, 0–100 by default, ≤ 2 decimals. */
export function zPercent(b: Bounds = {}) {
  return fromParser((raw) => parsePercentInput(raw, b));
}

/** Any decimal with an explicit precision (hours, multipliers, metres). */
export function zDecimal(decimals: number, b: Bounds = {}) {
  return fromParser((raw) => parseNumberInput(raw, { ...b, decimals }));
}

/** Trimmed text with a length cap; `min` 1 makes it required. */
export function zText(max: number, min = 0) {
  return z.string().trim().min(min).max(max);
}

/** YYYY-MM-DD calendar date (a date-only input). Validates the day exists. */
export const zDateOnly = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }, { params: { code: "INVALID_DATE" } });
