import { test } from "node:test";
import assert from "node:assert/strict";
import { describePermissionError, getOrRequestPermission, withPermissionTimeout } from "../permission-probe";

const res = (status: string, granted = status === "granted") => ({ status, granted, canAskAgain: status !== "denied" });

test("asks the OS prompt right away when never asked", async () => {
  let asked = 0;
  const r = await getOrRequestPermission(async () => res("undetermined"), async () => { asked++; return res("granted"); });
  assert.equal(asked, 1);
  assert.equal(r.granted, true);
});

test("does not re-ask when already granted or denied", async () => {
  let asked = 0;
  const req = async () => { asked++; return res("granted"); };
  assert.equal((await getOrRequestPermission(async () => res("granted"), req)).granted, true);
  assert.equal((await getOrRequestPermission(async () => res("denied"), req)).granted, false);
  assert.equal(asked, 0);
});

test("a rejected native check surfaces its code and message", async () => {
  const err = Object.assign(new Error("Permissions module not found."), { code: "E_NO_PERMISSIONS" });
  await assert.rejects(getOrRequestPermission(async () => { throw err; }, async () => res("granted")), (e) => {
    assert.equal(describePermissionError(e), "E_NO_PERMISSIONS Permissions module not found.");
    return true;
  });
});

test("a native check that never settles times out instead of spinning", async () => {
  await assert.rejects(withPermissionTimeout(new Promise(() => {}), 20), (e) => {
    assert.match(describePermissionError(e), /^TIMEOUT/);
    return true;
  });
});
