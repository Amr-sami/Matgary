import { test } from "node:test";
import assert from "node:assert/strict";
import { diffSettings, settingsFieldsEqual } from "../endpoints/settings";

// The receipt screen copies receiptBlockAlignments into its draft; an
// untouched page must not read as "unsaved changes".
test("copied alignment maps compare equal", () => {
  const server = { receiptBlockAlignments: { logo: "left" as const } };
  const draft = { receiptBlockAlignments: { ...server.receiptBlockAlignments } };
  assert.equal(settingsFieldsEqual(server, draft, ["receiptBlockAlignments"]), true);
  assert.deepEqual(diffSettings(server, draft, ["receiptBlockAlignments"]), {});
});

test("a changed alignment is still detected", () => {
  const server = { receiptBlockAlignments: { logo: "left" as const } };
  const draft = { receiptBlockAlignments: { logo: "right" as const } };
  assert.equal(settingsFieldsEqual(server, draft, ["receiptBlockAlignments"]), false);
  const added = { receiptBlockAlignments: { logo: "left" as const, footer: "right" as const } };
  assert.equal(settingsFieldsEqual(server, added, ["receiptBlockAlignments"]), false);
});
