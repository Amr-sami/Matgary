/** Inventory count qty (server: countedQty int min 0 max 1_000_000). */
import { test } from "node:test";
import assert from "node:assert/strict";

import { COUNT } from "../field-rules";
import { numberValue, sanitizeNumberField } from "../number-field";

test("Arabic number pad digits are folded, not stripped to 0", () => {
  const typed = sanitizeNumberField("١٢", COUNT.countedQty);
  assert.equal(typed, "12");
  assert.equal(numberValue(typed, COUNT.countedQty), 12);
  assert.equal(numberValue("۷", COUNT.countedQty), 7);
});

test("0 allowed, ceiling 1,000,000, decimals and junk rejected", () => {
  assert.equal(numberValue("0", COUNT.countedQty), 0);
  assert.equal(numberValue("1000000", COUNT.countedQty), 1_000_000);
  assert.equal(numberValue("1000001", COUNT.countedQty), undefined);
  assert.equal(numberValue("1.5", COUNT.countedQty), undefined);
  assert.equal(numberValue("", COUNT.countedQty), undefined);
  assert.equal(numberValue("x", COUNT.countedQty), undefined);
});
