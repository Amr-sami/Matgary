/** POS: paid-now and customer phone (server: sales/cart/route.ts). */
import { test } from "node:test";
import assert from "node:assert/strict";

import { POS, paidNowRules } from "../field-rules";
import { numberValue, parseNumberField } from "../number-field";
import { optionalMobileError } from "../text-rules";

const t = (p: string) => p.replace("common.validation.", "");

test("paid now: Arabic digits are kept (were stripped to 0)", () => {
  assert.equal(numberValue("٥٠٠", paidNowRules(1000)), 500);
  assert.equal(numberValue("۲۵۰٫۵", paidNowRules(1000)), 250.5);
});

test("paid now: '12,5' is 12.5, not 125; '1.2.3' is an error, not 0", () => {
  assert.equal(numberValue("12,5", paidNowRules(1000)), 12.5);
  assert.equal(numberValue("1.2.3", paidNowRules(1000)), undefined);
});

test("paid now: empty is fine (full amount on account); over the total is an error, not a clamp", () => {
  assert.equal(numberValue("", paidNowRules(1000)), null);
  const over = parseNumberField("1000.01", paidNowRules(1000));
  assert.equal(over.ok, false);
  assert.equal(!over.ok && over.error, "TOO_LARGE");
  assert.equal(numberValue("1000", paidNowRules(1000)), 1000);
  assert.equal(numberValue("0.005", paidNowRules(1000)), undefined, "3 decimals");
});

test("paid now: never above the server cap even on a huge total", () => {
  assert.equal(paidNowRules(50_000_000).max, POS.PAID_NOW_MAX);
});

test("customer phone: invalid is caught before submit (server would drop it)", () => {
  assert.equal(optionalMobileError("", t), null);
  assert.equal(optionalMobileError("٠١٠٠١٢٣٤٥٦٧", t), null);
  assert.equal(optionalMobileError("0123", t), "INVALID_PHONE");
  assert.equal(POS.CUSTOMER_PHONE_MAX, 40);
});
