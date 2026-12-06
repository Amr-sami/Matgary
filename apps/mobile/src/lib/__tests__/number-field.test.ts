/**
 * The mobile numeric-field helper (on top of the shared domain parser).
 * Run: npx tsx --test src/lib/__tests__/number-field.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  MONEY_STORAGE_MAX,
  INT4_MAX,
  numberFieldError,
  numberKeyboard,
  numberValue,
  parseNumberField,
  sanitizeNumberField,
  validationIssueText,
  type Translate,
} from "../number-field.ts";

/** A translator that echoes key + vars, like the real one for unknown keys. */
const KNOWN = new Set([
  "REQUIRED", "NOT_A_NUMBER", "NEGATIVE", "NOT_INTEGER", "TOO_MANY_DECIMALS", "TOO_SMALL", "TOO_LARGE",
  "INVALID", "INVALID_PHONE", "INVALID_EMAIL", "TOO_LONG", "TOO_SHORT", "INVALID_JSON",
]);
const t: Translate = (path, vars) => {
  const code = path.replace("common.validation.", "");
  if (!path.startsWith("common.validation.") || !KNOWN.has(code)) return path;
  const tail = vars ? `|${vars.min ?? ""}|${vars.max ?? ""}|${vars.decimals ?? ""}` : "";
  return tail.replace(/\|/g, "") ? `${code}${tail}` : code;
};

const money = { kind: "money" } as const;
const qty = { kind: "integer" } as const;

test("Arabic-Indic and Persian digits parse as Latin", () => {
  assert.equal(numberValue("٥٠٠", money), 500);
  assert.equal(numberValue("۱۲۳", qty), 123);
  assert.equal(numberValue("١٢٫٥", money), 12.5);
});

test("decimal comma vs thousands comma", () => {
  assert.equal(numberValue("12,5", money), 12.5);
  assert.equal(numberValue("12,50", money), 12.5);
  assert.equal(numberValue("1,234", money), 1234);
  assert.equal(numberValue("1,234.50", money), 1234.5);
  assert.equal(numberValue("1,23,4", money), undefined);
});

test("more than 2 decimals is an error, never rounded", () => {
  const r = parseNumberField("12.345", money);
  assert.equal(r.ok, false);
  assert.equal(numberFieldError(r, t), "TOO_MANY_DECIMALS|||2");
});

test("negative is rejected unless the kind is signed", () => {
  assert.equal(parseNumberField("-5", money).ok, false);
  assert.equal(numberValue("-5", { kind: "signedInteger" }), -5);
  assert.equal(numberValue("−5", { kind: "signedMoney" }), -5);
});

test("empty / whitespace: REQUIRED, or null when optional", () => {
  assert.equal(numberFieldError(parseNumberField("", money), t), "REQUIRED");
  assert.equal(numberFieldError(parseNumberField("   ", money), t), "REQUIRED");
  assert.equal(numberValue("  ", { kind: "money", optional: true }), null);
});

test("junk is an error, never 0", () => {
  assert.equal(numberValue("abc", money), undefined);
  assert.equal(numberValue("1.2.3", money), undefined);
  assert.equal(numberFieldError(parseNumberField("12a", money), t), "NOT_A_NUMBER");
});

test("ceilings: storage max for money, int4 for integers, explicit max wins", () => {
  assert.equal(numberValue(String(MONEY_STORAGE_MAX), money), MONEY_STORAGE_MAX);
  assert.equal(numberValue("10000000000", money), undefined);
  assert.equal(numberValue(String(INT4_MAX + 1), qty), undefined);
  assert.equal(numberFieldError(parseNumberField("1001", { kind: "money", max: 1000 }), t), "TOO_LARGE||1000|");
});

test("integer fields given decimals: NOT_INTEGER (no truncation)", () => {
  assert.equal(numberFieldError(parseNumberField("2.7", qty), t), "NOT_INTEGER");
  assert.equal(numberValue("2.0", qty), 2);
});

test("zero and minimum", () => {
  assert.equal(numberValue("0", qty), 0);
  assert.equal(numberFieldError(parseNumberField("0", { kind: "integer", min: 1 }), t), "TOO_SMALL|1||");
});

test("percent: 0–100", () => {
  assert.equal(numberValue("100", { kind: "percent" }), 100);
  assert.equal(numberFieldError(parseNumberField("100.5", { kind: "percent" }), t), "TOO_LARGE||100|");
});

test("sanitize keeps every digit (folded) and drops letters", () => {
  assert.equal(sanitizeNumberField("٥٠٠ ج", money), "500");
  assert.equal(sanitizeNumberField("۱۲٫۵", money), "12.5");
  assert.equal(sanitizeNumberField("-3", qty), "3");
  assert.equal(sanitizeNumberField("-3", { kind: "signedInteger" }), "-3");
  assert.equal(sanitizeNumberField("3.5", qty), "3.5", "separator kept so the parser can say NOT_INTEGER");
});

test("keypad per kind (signed kinds need a minus key)", () => {
  assert.equal(numberKeyboard("money"), "decimal-pad");
  assert.equal(numberKeyboard("integer"), "number-pad");
  assert.equal(numberKeyboard("signedInteger"), "numbers-and-punctuation");
  assert.equal(numberKeyboard("percent"), "decimal-pad");
});

test("unknown codes fall back to INVALID", () => {
  assert.equal(validationIssueText({ code: "SOMETHING_NEW" }, t), "INVALID");
});
