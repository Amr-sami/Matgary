/**
 * Run:  npx tsx --test packages/domain/src/store-handle/__tests__/handle.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { handleFromStoreName, sanitizeHandleInput } from "../handle";

test("examples from the product owner", () => {
  assert.equal(handleFromStoreName("الحناوي ستور"), "elhenawystore");
  assert.equal(handleFromStoreName("كورنر ستور"), "cornerstore");
});

test("Latin names pass through, lowercased and joined", () => {
  assert.equal(handleFromStoreName("Corner Store"), "cornerstore");
  assert.equal(handleFromStoreName("Elhenawy Parfums"), "elhenawyparfums");
});

test("unknown Arabic words are spelled letter by letter", () => {
  assert.equal(handleFromStoreName("حناوي"), "henawy");
  assert.equal(handleFromStoreName("مخزن"), "mekhzen");
  assert.equal(handleFromStoreName("الشروق"), "elsherok");
  assert.equal(handleFromStoreName("عالم الموبايلات"), "alemelmobaylat");
});

test("al- prefix on a known word", () => {
  assert.equal(handleFromStoreName("الماركت"), "elmarket");
});

test("digits, diacritics and punctuation", () => {
  assert.equal(handleFromStoreName("متجر ٢٤"), "store24");
  assert.equal(handleFromStoreName("مَتْجَر"), "store");
  assert.equal(handleFromStoreName("أولاد سامي - للتجارة"), "awladsamytrading");
});

test("always a valid handle or empty", () => {
  for (const name of ["", " ", "!!", "؟", "ستور", "a", "متجر الحاج محمد للعطور والساعات والنظارات الأصلية"]) {
    const h = handleFromStoreName(name);
    assert.ok(h === "" || /^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(h), `${name} → ${h}`);
    assert.ok(h.length <= 40);
  }
});

test("handle input: Arabic is spelled, other characters dropped", () => {
  assert.equal(sanitizeHandleInput("كورنر ستور"), "cornerstore");
  assert.equal(sanitizeHandleInput("My Shop!"), "myshop");
  assert.equal(sanitizeHandleInput("cairo-2"), "cairo-2");
});
