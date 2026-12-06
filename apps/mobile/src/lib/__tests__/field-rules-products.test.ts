/**
 * Products: the rules the add-product wizard and the product detail screen use
 * (lib/field-rules.ts), checked against the server's schema
 * (apps/web/app/api/products/route.ts, [id]/route.ts, [id]/adjust).
 * Run: npx tsx --test src/lib/__tests__/field-rules-products.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { PRODUCT, SCANNER_MANUAL_MAX } from "../field-rules";
import { numberKeyboard, numberValue, parseNumberField } from "../number-field";

test("create price: Arabic digits / decimal comma accepted; 3 decimals, junk, 0 rejected", () => {
  assert.equal(numberValue("١٢٫٥٠", PRODUCT.createPrice), 12.5);
  assert.equal(numberValue("12,5", PRODUCT.createPrice), 12.5);
  assert.equal(numberValue("12.345", PRODUCT.createPrice), undefined);
  assert.equal(numberValue("abc", PRODUCT.createPrice), undefined);
  // stricter than the server (min 0) on purpose — undefined rule 1.
  const zero = parseNumberField("0", PRODUCT.createPrice);
  assert.equal(zero.ok, false);
  assert.equal(!zero.ok && zero.error, "TOO_SMALL");
  assert.equal(numberValue("10000000000", PRODUCT.createPrice), undefined, "numeric(12,2) overflow");
});

test("cost optional: empty = not sent, typed junk = error", () => {
  assert.equal(numberValue("", PRODUCT.createCost), null);
  assert.equal(numberValue("x", PRODUCT.createCost), undefined);
  assert.equal(numberValue("۵", PRODUCT.createCost), 5);
});

test("opening stock / threshold are integers (no truncation)", () => {
  assert.equal(numberValue("2.5", PRODUCT.createQuantity), undefined);
  assert.equal(numberValue("٣", PRODUCT.createQuantity), 3);
  assert.equal(numberValue("", PRODUCT.createThreshold), null, "server default 3");
  assert.equal(numberValue("0", PRODUCT.createThreshold), 0, "server allows 0");
  assert.equal(numberValue("0", PRODUCT.editThreshold), 0);
});

test("edit price allows 0 like the server; decimal comma consistent with create", () => {
  assert.equal(numberValue("0", PRODUCT.editPrice), 0);
  assert.equal(numberValue("12,5", PRODUCT.editPrice), numberValue("12,5", PRODUCT.createPrice));
  assert.equal(numberValue("-1", PRODUCT.editCost), undefined);
});

test("stock delta: signed integer with a minus-capable keypad", () => {
  assert.equal(numberValue("-3", PRODUCT.stockDelta), -3);
  assert.equal(numberValue("+٣", PRODUCT.stockDelta), 3);
  assert.equal(numberValue("−۲", PRODUCT.stockDelta), -2);
  assert.equal(numberValue("1.5", PRODUCT.stockDelta), undefined);
  assert.equal(numberValue("abc", PRODUCT.stockDelta), undefined, "junk is an error, not 0");
  assert.equal(numberKeyboard(PRODUCT.stockDelta.kind), "numbers-and-punctuation");
});

test("text maxima equal the server's", () => {
  assert.equal(PRODUCT.NAME_MAX, 200);
  assert.equal(PRODUCT.BRAND_MAX, 80);
  assert.equal(PRODUCT.SKU_MAX, 80);
  assert.equal(SCANNER_MANUAL_MAX, 120);
});
