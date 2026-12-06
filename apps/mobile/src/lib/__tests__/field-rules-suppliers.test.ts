/** Suppliers, supplier pay, purchase orders, customer settle. */
import { test } from "node:test";
import assert from "node:assert/strict";

import { EXPENSE, PURCHASE, SETTLE_AMOUNT, SUPPLIER } from "../field-rules";
import { numberValue, parseNumberField } from "../number-field";
import { optionalEmailError } from "../text-rules";

const t = (p: string) => p.replace("common.validation.", "");

test("customer settle / partial pay: Arabic digits kept, comma decimal, server cap 10M", () => {
  assert.equal(numberValue("٥٠٠", SETTLE_AMOUNT), 500);
  assert.equal(numberValue("12,5", SETTLE_AMOUNT), 12.5, "was 125");
  assert.equal(numberValue("10000000", SETTLE_AMOUNT), 10_000_000);
  assert.equal(numberValue("10000000.01", SETTLE_AMOUNT), undefined);
  assert.equal(numberValue("1.234", SETTLE_AMOUNT), undefined);
});

test("supplier pay: > 0, 2 decimals, Persian digits", () => {
  assert.equal(numberValue("۱۰۰", EXPENSE.amount), 100);
  assert.equal(parseNumberField("0", EXPENSE.amount).ok, false);
  assert.equal(numberValue("0.01", EXPENSE.amount), 0.01);
});

test("PO line quantity adopts the server's min 1 (0 was allowed client-side)", () => {
  const zero = parseNumberField("0", PURCHASE.quantity);
  assert.equal(!zero.ok && zero.error, "TOO_SMALL");
  assert.equal(numberValue("1.5", PURCHASE.quantity), undefined);
  assert.equal(numberValue("٣", PURCHASE.quantity), 3);
});

test("PO unit cost: '12,5' is 12.5 (was NaN → 0), junk is an error (was 0)", () => {
  assert.equal(numberValue("12,5", PURCHASE.unitCost), 12.5);
  assert.equal(numberValue("abc", PURCHASE.unitCost), undefined);
  assert.equal(numberValue("0", PURCHASE.unitCost), 0, "server min 0");
});

test("supplier limits match the server; email checked inline", () => {
  assert.deepEqual(
    [SUPPLIER.NAME_MAX, SUPPLIER.PHONE_MAX, SUPPLIER.EMAIL_MAX, SUPPLIER.ADDRESS_MAX, SUPPLIER.NOTES_MAX],
    [120, 40, 120, 255, 2000],
  );
  assert.equal(optionalEmailError("supplier@", t), "INVALID_EMAIL");
  assert.equal(optionalEmailError("", t), null);
  assert.equal(PURCHASE.LINE_NAME_MAX, 200);
});
