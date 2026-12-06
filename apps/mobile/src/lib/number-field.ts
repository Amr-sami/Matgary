/**
 * Numeric text fields — the one place a mobile screen turns what a person
 * typed into a number.
 *
 * Every rule lives in @matgary/domain/validation/number-input (shared with the
 * web and the server): Arabic-Indic ٠-٩ and Persian ۰-۹ digits are accepted,
 * "٫" is the decimal point, "12,5" is 12.5 while "1,234" is a thousand, more
 * decimals than allowed is an error (never rounded), junk is an error (never
 * 0). This file only maps a field KIND to those options, to the right keypad,
 * and to the localised `common.validation.<CODE>` sentence.
 *
 * Pure: no React Native, no i18n store — the translator is passed in so the
 * logic runs under `node --test`.
 */
import {
  INT4_MAX,
  MONEY_STORAGE_MAX,
  parseNumberInput,
  sanitizeNumberTyping,
  type DecimalOptions,
  type NumberInputError,
  type NumberParse,
} from "@matgary/domain/validation/number-input";

export { INT4_MAX, MONEY_STORAGE_MAX };
export type { NumberParse, NumberInputError };

/**
 * - money          EGP, ≤ 2 decimals, ≥ 0, ≤ MONEY_STORAGE_MAX unless `max`.
 * - signedMoney    as money, minus allowed (adjustments).
 * - integer        whole numbers ≥ 0 (quantities, thresholds, points, days).
 * - signedInteger  whole numbers, minus allowed (stock delta).
 * - percent        0–100, ≤ 2 decimals.
 * - decimal        ≥ 0 with `decimals` places (default 2) — rates, hours.
 */
export type NumberFieldKind = "money" | "signedMoney" | "integer" | "signedInteger" | "percent" | "decimal";

export interface NumberFieldRules {
  kind: NumberFieldKind;
  min?: number;
  max?: number;
  /** Empty is valid (value null) instead of REQUIRED. */
  optional?: boolean;
  /** Only for kind "decimal". */
  decimals?: number;
}

/** Long enough for "9,999,999,999.99" plus a sign; stops a paste of a novel. */
export const NUMBER_TEXT_MAX = 20;

export function isSigned(kind: NumberFieldKind): boolean {
  return kind === "signedMoney" || kind === "signedInteger";
}

export function numberOptions(rules: NumberFieldRules): DecimalOptions {
  const { kind, min, max, optional } = rules;
  switch (kind) {
    case "money":
    case "signedMoney":
      return { decimals: 2, min, max: max ?? MONEY_STORAGE_MAX, allowNegative: kind === "signedMoney", optional };
    case "integer":
    case "signedInteger":
      return { decimals: 0, min, max: max ?? INT4_MAX, allowNegative: kind === "signedInteger", optional };
    case "percent":
      return { decimals: rules.decimals ?? 2, min: min ?? 0, max: max ?? 100, optional };
    case "decimal":
      return { decimals: rules.decimals ?? 2, min, max, optional };
  }
}

/** Parse on blur / submit. */
export function parseNumberField(text: string, rules: NumberFieldRules): NumberParse {
  return parseNumberInput(text, numberOptions(rules));
}

/** The parsed value, or undefined when the text is not acceptable. */
export function numberValue(text: string, rules: NumberFieldRules): number | null | undefined {
  const r = parseNumberField(text, rules);
  return r.ok ? r.value : undefined;
}

/** onChangeText: folds Arabic/Persian digits, never deletes a typed digit. */
export function sanitizeNumberField(text: string, rules: Pick<NumberFieldRules, "kind">): string {
  return sanitizeNumberTyping(text, { allowNegative: isSigned(rules.kind) });
}

export type NumberKeyboard = "decimal-pad" | "number-pad" | "numbers-and-punctuation";

/**
 * Keypad per kind. iOS `number-pad` / `decimal-pad` have no minus key, so a
 * signed field gets `numbers-and-punctuation`.
 */
export function numberKeyboard(kind: NumberFieldKind): NumberKeyboard {
  if (isSigned(kind)) return "numbers-and-punctuation";
  if (kind === "integer") return "number-pad";
  return "decimal-pad";
}

// ------------------------------------------------------------------ messages

/** `t` from @/i18n, injected (keeps this file free of the native store). */
export type Translate = (path: string, vars?: Record<string, string | number>) => string;

/** One problem: a parser error, or a server `fields[]` entry. */
export interface ValidationIssue {
  code: string;
  min?: number;
  max?: number;
  decimals?: number;
}

function fmt(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return "";
  // Latin digits in both locales (doc 03 §"Digits"); no Intl on Hermes.
  return String(n);
}

/** `common.validation.<CODE>` with {min}/{max}/{decimals}; INVALID when unknown. */
export function validationIssueText(issue: ValidationIssue, t: Translate): string {
  const path = `common.validation.${issue.code}`;
  const vars = { min: fmt(issue.min), max: fmt(issue.max), decimals: fmt(issue.decimals) };
  const s = t(path, vars);
  return s === path || !s ? t("common.validation.INVALID") : s;
}

/** The inline sentence for a parse result, or null when it is acceptable. */
export function numberFieldError(result: NumberParse, t: Translate): string | null {
  if (result.ok) return null;
  return validationIssueText(
    { code: result.error, min: result.min, max: result.max, decimals: result.decimals },
    t,
  );
}
