/** Expense / recurring / money-movement amount (server: amount min 0, numeric(12,2)). */
import { test } from "node:test";
import assert from "node:assert/strict";

import { EXPENSE } from "../field-rules";
import { MONEY_STORAGE_MAX, numberValue, parseNumberField } from "../number-field";

test("decimal comma and thousands agree with the server's parser", () => {
  assert.equal(numberValue("12,5", EXPENSE.amount), 12.5);
  assert.equal(numberValue("1,250", EXPENSE.amount), 1250, "was 1.25 with the old ','→'.' copies");
  assert.equal(numberValue("١٬٢٥٠٫٧٥", EXPENSE.amount), 1250.75);
});

test("unlimited decimals are rejected (Postgres used to round silently)", () => {
  const r = parseNumberField("10.999", EXPENSE.amount);
  assert.equal(!r.ok && r.error, "TOO_MANY_DECIMALS");
});

test("0 / negative / overflow / junk / whitespace", () => {
  assert.equal(numberValue("0", EXPENSE.amount), undefined, "stricter than server (kept, rule 6)");
  assert.equal(numberValue("-5", EXPENSE.amount), undefined);
  assert.equal(numberValue(String(MONEY_STORAGE_MAX), EXPENSE.amount), MONEY_STORAGE_MAX);
  assert.equal(numberValue("99999999999", EXPENSE.amount), undefined);
  assert.equal(numberValue("12x", EXPENSE.amount), undefined);
  assert.equal(numberValue("   ", EXPENSE.amount), undefined);
});

test("text limits", () => {
  assert.equal(EXPENSE.TITLE_MAX, 200);
  assert.equal(EXPENSE.NOTE_MAX, 500);
  assert.equal(EXPENSE.REFERENCE_MAX, 80);
});
