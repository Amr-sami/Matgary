import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { shouldRemintForDeviceToken } from "../push-token-gate";

// iOS fires didRegisterForRemoteNotifications — and so addPushTokenListener —
// on every registerForRemoteNotifications(). Re-minting on an unchanged token
// re-registered, which fired the listener again: an endless loop on iPhones.
describe("shouldRemintForDeviceToken", () => {
  it("ignores the echo of the token we just minted from", () => {
    assert.equal(shouldRemintForDeviceToken("abc", "abc", false), false);
  });
  it("ignores any event while a mint is in flight", () => {
    assert.equal(shouldRemintForDeviceToken("new", "abc", true), false);
    assert.equal(shouldRemintForDeviceToken("abc", null, true), false);
  });
  it("re-mints for a genuinely rotated token", () => {
    assert.equal(shouldRemintForDeviceToken("new", "abc", false), true);
  });
  it("re-mints when nothing was minted yet", () => {
    assert.equal(shouldRemintForDeviceToken("abc", null, false), true);
  });
});
