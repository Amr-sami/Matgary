// Localised text for a validation code (`common.validation.<CODE>`), shared
// by inline field errors and server field errors.

import type { NumberParse } from "@matgary/domain/validation/number-input";
import { formatNumber } from "@/lib/i18n/format";
import type { Locale } from "@/lib/i18n/config";

export interface ValidationIssue {
  code: string;
  min?: number;
  max?: number;
  decimals?: number;
}

/** The slice of the dictionary these helpers read (works with the full
 *  Dictionary and with the reduced public-page client dictionary). */
export interface ValidationDict {
  common: { validation: Record<string, string> };
}

function fmt(n: number | undefined, locale: Locale): string {
  return n === undefined ? "" : formatNumber(n, locale);
}

export function validationText(issue: ValidationIssue, dict: ValidationDict, locale: Locale): string {
  const table = dict.common.validation;
  const msg = table[issue.code] ?? table.INVALID ?? issue.code;
  return msg
    .replace("{min}", fmt(issue.min, locale))
    .replace("{max}", fmt(issue.max, locale))
    .replace("{decimals}", issue.decimals === undefined ? "" : String(issue.decimals));
}

/** Inline error for a parsed number field, or undefined when it is valid. */
export function numberErrorText(r: NumberParse, dict: ValidationDict, locale: Locale): string | undefined {
  if (r.ok) return undefined;
  return validationText({ code: r.error, min: r.min, max: r.max, decimals: r.decimals }, dict, locale);
}

/** Inline error for a text length limit (maxLength already stops typing;
 *  this covers pasted / pre-filled values and minimums). */
export function textErrorText(
  value: string,
  limits: { min?: number; max?: number; required?: boolean },
  dict: ValidationDict,
  locale: Locale,
): string | undefined {
  const v = value.trim();
  if (limits.required && v.length === 0) return validationText({ code: "REQUIRED" }, dict, locale);
  if (limits.min !== undefined && v.length > 0 && v.length < limits.min) {
    return validationText({ code: "TOO_SHORT", min: limits.min }, dict, locale);
  }
  if (limits.max !== undefined && v.length > limits.max) {
    return validationText({ code: "TOO_LONG", max: limits.max }, dict, locale);
  }
  return undefined;
}
