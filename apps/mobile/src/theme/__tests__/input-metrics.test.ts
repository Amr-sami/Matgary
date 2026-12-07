/**
 * Run:  node --test --experimental-strip-types apps/mobile/src/theme/__tests__/input-metrics.test.ts
 *
 * Android clipped the digits of the ± stepper quantity boxes (inventory count
 * line sheet, purchase-order builder). The shared input style must strip
 * Android's EditText padding / font padding and keep Cairo's line box inside
 * the fixed height.
 */
/// <reference types="node" />
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// prettier-ignore
// @ts-ignore TS5097 — explicit .ts extension required by `node --test`
import { ANDROID_INPUT_RESET, CAIRO_LINE_RATIO, fixedHeightInput, maxFontSizeFor } from "../input-metrics.ts";

const here = dirname(fileURLToPath(import.meta.url));
const src = (p: string) => readFileSync(resolve(here, "../../..", p), "utf8");

test("the Android reset removes EditText padding and font padding, and centres the line", () => {
  assert.equal(ANDROID_INPUT_RESET.paddingVertical, 0);
  assert.equal(ANDROID_INPUT_RESET.paddingTop, 0);
  assert.equal(ANDROID_INPUT_RESET.paddingBottom, 0);
  assert.equal(ANDROID_INPUT_RESET.includeFontPadding, false);
  assert.equal(ANDROID_INPUT_RESET.textAlignVertical, "center");
});

test("the font size is clamped so Cairo's line box fits the fixed height", () => {
  // The count sheet's 44dp box could not hold a 24pt Cairo line (45dp).
  assert.ok(24 * CAIRO_LINE_RATIO > 44 - 2);
  const count = fixedHeightInput(44, 24);
  assert.equal(count.height, 44);
  assert.equal(count.fontSize, 22);
  assert.ok(count.fontSize * CAIRO_LINE_RATIO <= 44 - 2);
  // A size that already fits is kept.
  assert.equal(fixedHeightInput(36, 15).fontSize, 15);
  assert.equal(fixedHeightInput(40, 15).fontSize, 15);
  assert.equal(maxFontSizeFor(52), 26);
  assert.equal(fixedHeightInput(44, 24).includeFontPadding, false);
});

test("the stepper quantity inputs use the shared fixed-height style", () => {
  // Regression guard: each stepper box that clipped on the field phone builds
  // its style from fixedHeightInput (never a bare height + fontSize).
  for (const file of [
    "src/components/inventory-count/CountLineSheet.tsx",
    "src/components/purchases/PoBuilderSheet.tsx",
    "src/app/(app)/inventory/[id].tsx",
  ]) {
    assert.match(src(file), /fixedHeightInput\(|ANDROID_INPUT_RESET/, file);
  }
});
