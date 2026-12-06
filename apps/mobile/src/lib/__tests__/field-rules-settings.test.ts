/** Store loyalty rates (numeric(8,4); server 0–100 / 0–1000). */
import { test } from "node:test";
import assert from "node:assert/strict";

import { loyaltyRateRules } from "../field-rules";
import { numberValue, parseNumberField } from "../number-field";

const points = loyaltyRateRules(100);
const egp = loyaltyRateRules(1000);

test("Arabic digits and ٫ are kept (were stripped to 0)", () => {
  assert.equal(numberValue("٠٫٥", points), 0.5);
  assert.equal(numberValue("۲", egp), 2);
});

test("ceilings and 4 decimals", () => {
  assert.equal(numberValue("100", points), 100);
  assert.equal(numberValue("100.0001", points), undefined);
  assert.equal(numberValue("0.0001", points), 0.0001);
  assert.equal(numberValue("0.00001", points), undefined);
  assert.equal(numberValue("1001", egp), undefined);
});

test("a minus is an error, not silently dropped", () => {
  const r = parseNumberField("-1", points);
  assert.equal(!r.ok && r.error, "NEGATIVE");
});
