/** Duplicate submit. Run: npx tsx --test src/lib/__tests__/single-flight.test.ts */
import { test } from "node:test";
import assert from "node:assert/strict";

import { createSingleFlight } from "../single-flight";

test("a second tap while the first is in flight is dropped", async () => {
  const once = createSingleFlight();
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const first = once(async () => {
    calls++;
    await gate;
    return "sent";
  });
  const second = once(async () => {
    calls++;
    return "dup";
  });
  assert.equal(once.busy, true);
  assert.equal(await second, undefined);
  release();
  assert.equal(await first, "sent");
  assert.equal(calls, 1);
  assert.equal(once.busy, false);
});

test("after a failure the action can be retried", async () => {
  const once = createSingleFlight();
  assert.equal(await once(async () => { throw new Error("400"); }), undefined);
  assert.equal(await once(async () => 2), 2);
});
