// Web form glue for numbers people type (input-validation pass).
//
// Every money / quantity / percent field on the web keeps its value as the
// STRING the person typed, folds Arabic-Indic / Persian digits as they type
// (sanitizeNumberTyping — never deletes a digit), and parses with the shared
// @matgary/domain parser on blur / submit. Junk is an inline error, never 0.
//
// Never use `type="number"` for these fields: browsers drop Arabic digits
// from it and an empty number input reads as "" → Number("") === 0.

import {
  INT4_MAX,
  MONEY_STORAGE_MAX,
  parseNumberInput,
  sanitizeNumberTyping,
  type NumberParse,
} from "@matgary/domain/validation/number-input";

export { INT4_MAX, MONEY_STORAGE_MAX };
export type { NumberParse };

export type NumberFieldKind = "money" | "integer" | "percent" | "decimal";

export interface NumberFieldSpec {
  kind: NumberFieldKind;
  min?: number;
  max?: number;
  /** Signed values (stock delta, payroll adjustment, manual credit). */
  allowNegative?: boolean;
  /** Empty is valid (value null). */
  optional?: boolean;
  /** Only for kind "decimal" (hours, multipliers). Default 2. */
  decimals?: number;
}

function decimalsOf(spec: NumberFieldSpec): number {
  switch (spec.kind) {
    case "integer":
      return 0;
    case "money":
    case "percent":
      return 2;
    case "decimal":
      return spec.decimals ?? 2;
  }
}

function defaultMax(spec: NumberFieldSpec): number | undefined {
  if (spec.max !== undefined) return spec.max;
  if (spec.kind === "money") return MONEY_STORAGE_MAX;
  if (spec.kind === "integer") return INT4_MAX;
  if (spec.kind === "percent") return 100;
  return undefined;
}

function defaultMin(spec: NumberFieldSpec): number | undefined {
  if (spec.min !== undefined) return spec.min;
  if (spec.kind === "percent") return 0;
  return undefined;
}

/** Parse what is in the field now under the shared rules. */
export function parseNumberField(raw: string | null | undefined, spec: NumberFieldSpec): NumberParse {
  return parseNumberInput(raw ?? "", {
    decimals: decimalsOf(spec),
    min: defaultMin(spec),
    max: defaultMax(spec),
    allowNegative: spec.allowNegative ?? false,
    optional: spec.optional ?? false,
  });
}

/** The value if valid, else undefined (null for an empty optional field). */
export function numberFieldValue(raw: string | null | undefined, spec: NumberFieldSpec): number | null | undefined {
  const r = parseNumberField(raw, spec);
  return r.ok ? r.value : undefined;
}

/** onChange clean-up: folds digits/separators, keeps every digit. */
export function sanitizeNumberField(raw: string, spec: NumberFieldSpec): string {
  return sanitizeNumberTyping(raw, { allowNegative: spec.allowNegative ?? false });
}

/** Longest text a number field accepts (sign + 10 digits + groups + 2dp is ~17). */
export const NUMBER_FIELD_MAX_LENGTH = 24;

export interface NumberInputAttrs {
  type: "text";
  inputMode: "decimal" | "numeric" | "text";
  dir: "ltr";
  autoComplete: "off";
  spellCheck: false;
  maxLength: number;
}

/** Keypad + direction attributes for a number field. Signed fields get the
 *  full text keypad: iOS numeric / decimal pads have no minus key. */
export function numberInputAttrs(spec: NumberFieldSpec): NumberInputAttrs {
  const inputMode = spec.allowNegative ? "text" : spec.kind === "integer" ? "numeric" : "decimal";
  return {
    type: "text",
    inputMode,
    dir: "ltr",
    autoComplete: "off",
    spellCheck: false,
    maxLength: NUMBER_FIELD_MAX_LENGTH,
  };
}

/** Render a number back into a field (state initialisers): plain Latin, no grouping. */
export function numberToField(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "";
  return String(n);
}
