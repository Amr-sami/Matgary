// Run: npm test -w @matgary/domain
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  INT4_MAX,
  MONEY_STORAGE_MAX,
  normalizeDigitCode,
  parseIntegerInput,
  parseMoneyInput,
  parseNumberInput,
  parsePercentInput,
  sanitizeNumberTyping,
} from "../number-input";

const ok = (value: number | null) => ({ ok: true, value });

test("money: Latin, Arabic-Indic and Persian digits give the same value", () => {
  assert.deepEqual(parseMoneyInput("500"), ok(500));
  assert.deepEqual(parseMoneyInput("٥٠٠"), ok(500));
  assert.deepEqual(parseMoneyInput("۵۰۰"), ok(500));
  assert.deepEqual(parseMoneyInput("١٢٫٥٠"), ok(12.5));
  assert.deepEqual(parseMoneyInput("۱۲٫۵"), ok(12.5));
});

test("money: separators — thousands groups, decimal comma, Arabic separators", () => {
  assert.deepEqual(parseMoneyInput("1,234"), ok(1234));
  assert.deepEqual(parseMoneyInput("12,345.50"), ok(12345.5));
  assert.deepEqual(parseMoneyInput("١٬٢٣٤٫٥"), ok(1234.5));
  assert.deepEqual(parseMoneyInput("12,5"), ok(12.5));
  assert.deepEqual(parseMoneyInput("12،50"), ok(12.5));
  assert.deepEqual(parseMoneyInput(".5"), ok(0.5));
  assert.deepEqual(parseMoneyInput("5."), ok(5));
  assert.deepEqual(parseMoneyInput(" 1 000 "), ok(1000));
  assert.deepEqual(parseMoneyInput("‏500‎"), ok(500));
});

test("money: junk is an error, never 0", () => {
  for (const bad of ["abc", "1.2.3", "12,3456", "1,23,4", "--5", "5-", "1e3", "0x10", "Infinity", "NaN", ",", "."]) {
    const r = parseMoneyInput(bad);
    assert.equal(r.ok, false, bad);
    if (!r.ok) assert.equal(r.error, "NOT_A_NUMBER", bad);
  }
  assert.deepEqual(parseMoneyInput(Number.NaN), { ok: false, error: "NOT_A_NUMBER" });
  assert.deepEqual(parseMoneyInput(Number.POSITIVE_INFINITY), { ok: false, error: "NOT_A_NUMBER" });
  assert.deepEqual(parseMoneyInput({}), { ok: false, error: "NOT_A_NUMBER" });
});

test("money: empty is REQUIRED, or null when optional", () => {
  assert.deepEqual(parseMoneyInput(""), { ok: false, error: "REQUIRED" });
  assert.deepEqual(parseMoneyInput("   "), { ok: false, error: "REQUIRED" });
  assert.deepEqual(parseMoneyInput(undefined), { ok: false, error: "REQUIRED" });
  assert.deepEqual(parseMoneyInput("", { optional: true }), ok(null));
  assert.deepEqual(parseMoneyInput(null, { optional: true }), ok(null));
});

test("money: more than 2 decimals is rejected, never rounded", () => {
  assert.deepEqual(parseMoneyInput("12.345"), { ok: false, error: "TOO_MANY_DECIMALS", decimals: 2 });
  assert.deepEqual(parseMoneyInput(12.345), { ok: false, error: "TOO_MANY_DECIMALS", decimals: 2 });
  assert.deepEqual(parseMoneyInput("12.340"), ok(12.34));
  assert.deepEqual(parseMoneyInput(0.1 + 0.2), ok(0.1 + 0.2)); // binary noise is 2 dp
});

test("money: negative, min and max (storage ceiling by default)", () => {
  assert.deepEqual(parseMoneyInput("-5"), { ok: false, error: "NEGATIVE" });
  assert.deepEqual(parseMoneyInput("−5", { allowNegative: true }), ok(-5));
  assert.deepEqual(parseMoneyInput("-0"), ok(0));
  assert.deepEqual(parseMoneyInput("0.5", { min: 1 }), { ok: false, error: "TOO_SMALL", min: 1 });
  assert.deepEqual(parseMoneyInput(MONEY_STORAGE_MAX), ok(MONEY_STORAGE_MAX));
  assert.deepEqual(parseMoneyInput("10000000000"), { ok: false, error: "TOO_LARGE", max: MONEY_STORAGE_MAX });
  assert.deepEqual(parseMoneyInput("9".repeat(400)), { ok: false, error: "TOO_LARGE", max: MONEY_STORAGE_MAX });
  assert.deepEqual(parseMoneyInput("20", { max: 10 }), { ok: false, error: "TOO_LARGE", max: 10 });
});

test("integers: decimals are NOT_INTEGER, not truncated", () => {
  assert.deepEqual(parseIntegerInput("٣"), ok(3));
  assert.deepEqual(parseIntegerInput("1,000"), ok(1000));
  assert.deepEqual(parseIntegerInput("2.7"), { ok: false, error: "NOT_INTEGER" });
  assert.deepEqual(parseIntegerInput("2,5"), { ok: false, error: "NOT_INTEGER" });
  assert.deepEqual(parseIntegerInput(2.7), { ok: false, error: "NOT_INTEGER" });
  assert.deepEqual(parseIntegerInput("2.0"), ok(2));
  assert.deepEqual(parseIntegerInput(String(INT4_MAX + 1)), { ok: false, error: "TOO_LARGE", max: INT4_MAX });
  assert.deepEqual(parseIntegerInput("-3", { allowNegative: true }), ok(-3));
  assert.deepEqual(parseIntegerInput("+3", { allowNegative: true }), ok(3));
  assert.deepEqual(parseIntegerInput("-٣", { allowNegative: true }), ok(-3));
});

test("percent: 0–100, 2 decimals", () => {
  assert.deepEqual(parsePercentInput("١٠٠"), ok(100));
  assert.deepEqual(parsePercentInput("12.5"), ok(12.5));
  assert.deepEqual(parsePercentInput("100.01"), { ok: false, error: "TOO_LARGE", max: 100 });
  assert.deepEqual(parsePercentInput("-1"), { ok: false, error: "NEGATIVE" });
  assert.deepEqual(parsePercentInput("-1", { allowNegative: true, min: -100 }), ok(-1));
});

test("generic: decimals option", () => {
  assert.deepEqual(parseNumberInput("1.234", { decimals: 3 }), ok(1.234));
  assert.deepEqual(parseNumberInput("1.2345", { decimals: 3 }), { ok: false, error: "TOO_MANY_DECIMALS", decimals: 3 });
});

test("typing sanitiser folds digits and never deletes one", () => {
  assert.equal(sanitizeNumberTyping("٥٠٠"), "500");
  assert.equal(sanitizeNumberTyping("۱۲٫۵"), "12.5");
  assert.equal(sanitizeNumberTyping("12,5"), "12,5");
  assert.equal(sanitizeNumberTyping("EGP 1 200"), "1200");
  assert.equal(sanitizeNumberTyping("-5"), "5");
  assert.equal(sanitizeNumberTyping("-5", { allowNegative: true }), "-5");
  assert.equal(sanitizeNumberTyping("3.5"), "3.5");
  assert.equal(parseIntegerInput(sanitizeNumberTyping("3.5")).ok, false);
});

test("digit codes (OTP / TOTP / last4) keep Arabic and Persian digits", () => {
  assert.equal(normalizeDigitCode("١٢٣ ٤٥٦"), "123456");
  assert.equal(normalizeDigitCode("۱۲۳-۴۵۶"), "123456");
  assert.equal(normalizeDigitCode("12a3"), "123");
});

test("Hermes-safe source (no lookbehind, \\p{}, Intl, named groups, normalize)", () => {
  const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "number-input.ts");
  const src = readFileSync(file, "utf8");
  for (const bad of ["(?<=", "(?<!", "(?<", "\\p{", "\\P{", "Intl.", ".normalize("]) {
    assert.equal(src.includes(bad), false, bad);
  }
});
