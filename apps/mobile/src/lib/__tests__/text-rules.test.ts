/** Run: npx tsx --test src/lib/__tests__/text-rules.test.ts */
import { test } from "node:test";
import assert from "node:assert/strict";

import { egyptMobileE164, optionalEmailError, optionalMobileError, textError } from "../text-rules.ts";
import { localToday, toLocalIsoDay } from "../day.ts";
import type { Translate } from "../number-field.ts";

const t: Translate = (path, vars) =>
  path.startsWith("common.validation.") ? `${path.slice(18)}${vars?.max ? ":" + vars.max : ""}${vars?.min ? ":" + vars.min : ""}` : path;

test("Egyptian mobiles: Arabic digits, 0/20/+20 prefixes; landline/junk rejected", () => {
  assert.equal(egyptMobileE164("01001234567"), "+201001234567");
  assert.equal(egyptMobileE164("٠١٠٠١٢٣٤٥٦٧"), "+201001234567");
  assert.equal(egyptMobileE164("۰۱۲۰۰۱۲۳۴۵۶"), "+201200123456");
  assert.equal(egyptMobileE164("+20 100 123 4567"), "+201001234567");
  assert.equal(egyptMobileE164("0223456789"), null);
  assert.equal(egyptMobileE164("01301234567"), null);
  assert.equal(egyptMobileE164("abc"), null);
});

test("optional mobile: empty fine, invalid → INVALID_PHONE", () => {
  assert.equal(optionalMobileError("", t), null);
  assert.equal(optionalMobileError("  ", t), null);
  assert.equal(optionalMobileError("0100", t), "INVALID_PHONE");
  assert.equal(optionalMobileError("01001234567", t), null);
});

test("optional email", () => {
  assert.equal(optionalEmailError("", t), null);
  assert.equal(optionalEmailError("a@b.co", t), null);
  assert.equal(optionalEmailError("a@b", t), "INVALID_EMAIL");
  assert.equal(optionalEmailError("a b@c.d", t), "INVALID_EMAIL");
});

test("text length: required, min, max (overlong rejected), trimmed", () => {
  assert.equal(textError("  ", { required: true }, t), "REQUIRED");
  assert.equal(textError("a", { min: 2 }, t), "TOO_SHORT:2");
  assert.equal(textError("x".repeat(501), { max: 500 }, t), "TOO_LONG:500");
  assert.equal(textError(` ${"x".repeat(500)} `, { max: 500 }, t), null);
});

test("today is the LOCAL calendar day, not the UTC one", () => {
  // 01:30 local on 7 Dec — toISOString() would say 6 Dec in UTC+2.
  const d = new Date(2026, 11, 7, 1, 30);
  assert.equal(toLocalIsoDay(d), "2026-12-07");
  assert.equal(localToday(d), "2026-12-07");
  assert.equal(toLocalIsoDay(new Date(2026, 0, 5)), "2026-01-05");
});
