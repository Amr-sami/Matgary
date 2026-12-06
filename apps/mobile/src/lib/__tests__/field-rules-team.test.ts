/** Team member, compensation, payroll adjustment, tasks. */
import { test } from "node:test";
import assert from "node:assert/strict";

import { COMPENSATION, PAYROLL, TASK, TEAM } from "../field-rules";
import { numberValue, parseNumberField } from "../number-field";
import { optionalMobileError } from "../text-rules";

const t = (p: string) => p.replace("common.validation.", "");

test("staff phone: invalid is flagged (server would store null silently)", () => {
  assert.equal(optionalMobileError("0101234", t), "INVALID_PHONE");
  assert.equal(optionalMobileError("۰۱۱۰۰۱۲۳۴۵۶", t), null);
});

test("salary: Arabic digits no longer become 'not set'", () => {
  assert.equal(numberValue("٥٠٠٠", COMPENSATION.salary), 5000);
  assert.equal(numberValue("5,000", COMPENSATION.salary), 5000);
  assert.equal(numberValue("5000.555", COMPENSATION.salary), undefined);
  assert.equal(numberValue("0", COMPENSATION.salary), undefined);
});

test("standard hours: storage format numeric(6,2), optional", () => {
  assert.equal(numberValue("", COMPENSATION.standardHours), null);
  assert.equal(numberValue("173.33", COMPENSATION.standardHours), 173.33);
  assert.equal(numberValue("10000", COMPENSATION.standardHours), undefined);
});

test("payroll adjustment: magnitude, ≠ 0, Arabic digits", () => {
  assert.equal(numberValue("٢٥٠", PAYROLL.adjustment), 250);
  assert.equal(parseNumberField("0", PAYROLL.adjustment).ok, false);
  assert.equal(parseNumberField("abc", PAYROLL.adjustment).ok, false);
});

test("text limits match the server", () => {
  assert.deepEqual(
    [TEAM.USERNAME_MAX, TEAM.DISPLAY_NAME_MAX, TEAM.PASSWORD_MAX, TEAM.PHONE_MAX, TEAM.NATIONAL_ID_MAX, TEAM.ADDRESS_MAX],
    [40, 80, 128, 40, 40, 255],
  );
  assert.equal(PAYROLL.REASON_MAX, 500);
  assert.deepEqual([TASK.TITLE_MAX, TASK.DESCRIPTION_MAX], [200, 2000]);
});
