// One parser for every number a person types into Storo (web + mobile + server).
//
// Why: the app had 12+ local parsers that disagreed on Arabic-Indic digits,
// "," and junk (→0 / →NaN / →null). Typed Arabic digits were deleted, so
// "٥٠٠" became 0 in POS paid-now and customer settle. This module never
// turns bad input into a number: it returns a typed error code instead, and
// every client and the server share the same rules.
//
// Rules (input parsing only — no business rule lives here):
//  - Arabic-Indic ٠-٩ and Persian ۰-۹ digits are accepted; ٫ is the decimal
//    point; ٬ is a thousands separator; the Arabic comma ، is treated as ",".
//  - Spaces, NBSP, thin spaces and bidi/zero-width marks are ignored.
//  - "," is a thousands separator only in a well-formed group ("1,234",
//    "12,345.50"). A single "," followed by 1–2 digits and no "." is a decimal
//    comma ("12,5" = 12.5 — many Android decimal pads emit ","). Anything else
//    with a comma is NOT_A_NUMBER rather than a guess.
//  - Unicode minus / dashes become "-"; a leading "+" is allowed.
//  - More decimals than allowed → TOO_MANY_DECIMALS (never rounded).
//  - Empty → REQUIRED, or `null` when the field is optional.
//
// Hermes-safe: no lookbehind, no Unicode property escapes, no named groups,
// no dotAll flag, no Intl, no String normalisation APIs.

import { normalizeDigits } from "../collections/normalize";

export type NumberInputError =
  | "REQUIRED"
  | "NOT_A_NUMBER"
  | "NEGATIVE"
  | "NOT_INTEGER"
  | "TOO_MANY_DECIMALS"
  | "TOO_SMALL"
  | "TOO_LARGE";

export type NumberParse =
  | { ok: true; value: number | null }
  | { ok: false; error: NumberInputError; min?: number; max?: number; decimals?: number };

/** numeric(12,2) ceiling — the smallest money column in the schema. A value
 *  above it is a 500 from Postgres today; here it is TOO_LARGE. */
export const MONEY_STORAGE_MAX = 9_999_999_999.99;
/** Postgres int4 ceiling (quantities, thresholds, points). */
export const INT4_MAX = 2_147_483_647;

// Zero-width / bidi marks, Arabic letter mark, BOM, tatweel, and every space
// we may get from a keypad or a paste (NBSP, thin, narrow NBSP, ideographic).
const IGNORED_RE = /[\s  -‏‪-  ⁦-⁩؜﻿ـ　]/g;
const MINUS_RE = /[−‒–—‐‑﹣－]/g;
const THOUSANDS_RE = /^\d{1,3}(,\d{3})+(\.\d*)?$/;
const DECIMAL_COMMA_RE = /^\d+,\d{1,2}$/;
const PLAIN_RE = /^(\d*)(?:\.(\d*))?$/;

/** Fold digits / separators / marks to ASCII; does not validate. */
export function normalizeNumberText(raw: string): string {
  let s = normalizeDigits(String(raw));
  s = s.replace(/،/g, ","); // Arabic comma
  s = s.replace(MINUS_RE, "-");
  s = s.replace(IGNORED_RE, "");
  return s;
}

/**
 * Light clean-up for an input's onChange: folds Arabic/Persian digits and
 * separators to ASCII and drops characters that can never be part of a
 * number, WITHOUT deleting digits or reinterpreting commas. Validation is
 * parse*Input's job; this only keeps what the person typed readable.
 */
export function sanitizeNumberTyping(raw: string, opts: { allowNegative?: boolean } = {}): string {
  const s = normalizeNumberText(raw);
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c >= "0" && c <= "9") out += c;
    // Separators are always kept (an integer field shows "3.5" and the
    // parser says NOT_INTEGER — dropping the "." would silently mean 35).
    else if (c === "." || c === ",") out += c;
    else if ((c === "-" || c === "+") && out.length === 0 && (c === "+" || opts.allowNegative)) out += c;
  }
  return out;
}

interface Canonical {
  negative: boolean;
  int: string;
  frac: string;
}

function canonicalise(s: string): Canonical | null {
  let negative = false;
  let body = s;
  if (body[0] === "-" || body[0] === "+") {
    negative = body[0] === "-";
    body = body.slice(1);
  }
  if (body.indexOf(",") >= 0) {
    if (THOUSANDS_RE.test(body)) body = body.replace(/,/g, "");
    else if (DECIMAL_COMMA_RE.test(body)) body = body.replace(",", ".");
    else return null;
  }
  const m = PLAIN_RE.exec(body);
  if (!m) return null;
  const int = m[1] ?? "";
  const frac = m[2] ?? "";
  if (int === "" && frac === "") return null;
  return { negative, int: int === "" ? "0" : int, frac };
}

export interface DecimalOptions {
  /** Maximum digits after the point (0 = integer). Default 2. */
  decimals?: number;
  min?: number;
  max?: number;
  allowNegative?: boolean;
  /** Empty input → `{ ok: true, value: null }` instead of REQUIRED. */
  optional?: boolean;
}

/** Parse a typed (string) or JSON (number) value under the shared rules. */
export function parseNumberInput(raw: unknown, opts: DecimalOptions = {}): NumberParse {
  const decimals = opts.decimals ?? 2;
  const allowNegative = opts.allowNegative ?? false;
  let value: number;
  let fracDigits: number;

  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return { ok: false, error: "NOT_A_NUMBER" };
    value = raw;
    fracDigits = countFractionDigits(raw);
  } else if (raw === null || raw === undefined || (typeof raw === "string" && normalizeNumberText(raw) === "")) {
    return opts.optional ? { ok: true, value: null } : { ok: false, error: "REQUIRED" };
  } else if (typeof raw === "string") {
    const c = canonicalise(normalizeNumberText(raw));
    if (!c) return { ok: false, error: "NOT_A_NUMBER" };
    const frac = c.frac.replace(/0+$/, "");
    fracDigits = frac.length;
    value = Number(`${c.negative ? "-" : ""}${c.int}${frac ? "." + frac : ""}`);
    if (!Number.isFinite(value)) return { ok: false, error: "TOO_LARGE", max: opts.max };
  } else {
    return { ok: false, error: "NOT_A_NUMBER" };
  }

  if (Object.is(value, -0)) value = 0;
  if (value < 0 && !allowNegative) return { ok: false, error: "NEGATIVE" };
  if (fracDigits > decimals) {
    return decimals === 0
      ? { ok: false, error: "NOT_INTEGER" }
      : { ok: false, error: "TOO_MANY_DECIMALS", decimals };
  }
  if (opts.min !== undefined && value < opts.min) return { ok: false, error: "TOO_SMALL", min: opts.min };
  if (opts.max !== undefined && value > opts.max) return { ok: false, error: "TOO_LARGE", max: opts.max };
  if (decimals === 0 && !Number.isSafeInteger(value)) return { ok: false, error: "TOO_LARGE", max: opts.max };
  return { ok: true, value };
}

/** Digits after the point of a JS number, ignoring binary noise (0.1+0.2). */
function countFractionDigits(n: number): number {
  for (let d = 0; d <= 6; d++) {
    const scaled = n * Math.pow(10, d);
    if (Math.abs(scaled - Math.round(scaled)) < 1e-6 * Math.max(1, Math.abs(scaled) / 1e9)) return d;
  }
  return 7;
}

/** Money in EGP: ≤ 2 decimals, ≥ 0 by default, ≤ the storage ceiling. */
export function parseMoneyInput(
  raw: unknown,
  opts: Omit<DecimalOptions, "decimals"> = {},
): NumberParse {
  return parseNumberInput(raw, { ...opts, decimals: 2, max: opts.max ?? MONEY_STORAGE_MAX });
}

/** Whole numbers (quantities, thresholds, points, days). */
export function parseIntegerInput(
  raw: unknown,
  opts: Omit<DecimalOptions, "decimals"> = {},
): NumberParse {
  return parseNumberInput(raw, { ...opts, decimals: 0, max: opts.max ?? INT4_MAX });
}

/** Percentages: 0–100 with ≤ 2 decimals unless told otherwise. */
export function parsePercentInput(
  raw: unknown,
  opts: Omit<DecimalOptions, "decimals"> & { decimals?: number } = {},
): NumberParse {
  return parseNumberInput(raw, { decimals: 2, min: 0, max: 100, ...opts });
}

/** Digits-only codes (OTP, TOTP, last-4): folds Arabic/Persian digits, drops
 *  spaces/dashes, keeps every digit. Never deletes a typed digit. */
export function normalizeDigitCode(raw: string): string {
  const s = normalizeNumberText(raw);
  let out = "";
  for (let i = 0; i < s.length; i++) if (s[i] >= "0" && s[i] <= "9") out += s[i];
  return out;
}
