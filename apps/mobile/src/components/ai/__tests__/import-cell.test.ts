/** AI import editable cells. Run: npx tsx --test src/components/ai/__tests__/import-cell.test.ts */
import { test } from "node:test";
import assert from "node:assert/strict";

import { importCellValue } from "../import-cell";

test("integer column: 2.7 is an error (sent raw for the server to flag), not truncated", () => {
  const r = importCellValue("2.7", "integer");
  assert.equal(r.value, "2.7");
  assert.equal(r.parse?.ok, false);
  assert.equal(r.parse && !r.parse.ok && r.parse.error, "NOT_INTEGER");
});

test("Arabic digits and the decimal comma become numbers", () => {
  assert.equal(importCellValue("٥", "integer").value, 5);
  assert.equal(importCellValue("12,5", "money").value, 12.5);
  assert.equal(importCellValue("1,250", "money").value, 1250);
  assert.equal(importCellValue("۱۲٫۵", "number").value, 12.5);
});

test("money with 3 decimals is rejected, never rounded", () => {
  assert.equal(importCellValue("1.005", "money").parse?.ok, false);
});

test("empty → null; text columns untouched", () => {
  assert.equal(importCellValue("  ", "money").value, null);
  assert.equal(importCellValue("شاي ١", "text").value, "شاي ١");
});
