/** OTP / TOTP typing and auth limits. */
import { test } from "node:test";
import assert from "node:assert/strict";

import { AUTH, otpTyping } from "../field-rules";

test("an Arabic number pad can type the code (digits folded, not deleted)", () => {
  assert.equal(otpTyping("١٢٣٤٥٦"), "123456");
  assert.equal(otpTyping("۱۲۳۴۵۶"), "123456");
  assert.equal(otpTyping("123 456"), "123456");
  assert.equal(otpTyping("12-34-56-78"), "123456", "capped at 6");
  assert.equal(otpTyping("abc"), "");
});

test("limits equal the server's", () => {
  assert.equal(AUTH.PASSWORD_MAX, 128);
  assert.equal(AUTH.STORE_NAME_MAX, 80);
  assert.equal(AUTH.IDENTIFIER_MAX, 200);
  assert.equal(AUTH.CONFIRM_SLUG_MAX, 80);
});
