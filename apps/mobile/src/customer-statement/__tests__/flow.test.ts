/**
 * Run:  npx tsx --test apps/mobile/src/customer-statement/__tests__/flow.test.ts
 *
 * Field report: the statement button spun forever and the spin followed the
 * owner to a different customer. These pin the rules that stop it.
 */
/// <reference types="node" />
import { test } from "node:test";
import assert from "node:assert/strict";
// prettier-ignore
// @ts-ignore TS5097 — explicit .ts extension required by `node --test`
import { StatementTimeoutError, isForCustomer, launchShare, statementBusyFor, withTimeout } from "../flow.ts";

const never = () => new Promise<void>(() => {});

test("a share sheet whose promise never settles (Android) still ends the job", async () => {
  const t0 = Date.now();
  await launchShare(never, 30);
  assert.ok(Date.now() - t0 >= 25);
});

test("a share that settles quickly ends the job right away", async () => {
  await launchShare(async () => {}, 10_000);
});

test("a share that fails to open is an error; a late failure is not", async () => {
  await assert.rejects(launchShare(() => Promise.reject(new Error("no activity")), 1_000), /no activity/);
  await assert.rejects(
    launchShare(() => {
      throw new Error("sync throw");
    }, 1_000),
    /sync throw/,
  );
  let lateReject!: (e: Error) => void;
  const late = new Promise<void>((_, rej) => (lateReject = rej));
  await launchShare(() => late, 10);
  lateReject(new Error("after the sheet"));
  await new Promise((r) => setTimeout(r, 5)); // no unhandled rejection
});

test("the build step is bounded", async () => {
  await assert.rejects(withTimeout(new Promise(() => {}), 20), StatementTimeoutError);
  assert.equal(await withTimeout(Promise.resolve(7), 1_000), 7);
  await assert.rejects(withTimeout(Promise.reject(new Error("print failed")), 1_000), /print failed/);
});

test("busy and error state belong to the customer the job was started for", () => {
  const running = { isPending: true, variables: "+201000000001" };
  assert.equal(statementBusyFor(running, "+201000000001"), true);
  // Same screen instance, different customer: not spinning.
  assert.equal(statementBusyFor(running, "+201000000002"), false);
  assert.equal(statementBusyFor({ isPending: false, variables: "+201000000001" }, "+201000000001"), false);
  assert.equal(isForCustomer("+201000000001", "+201000000001"), true);
  assert.equal(isForCustomer("+201000000001", "+201000000002"), false);
  assert.equal(isForCustomer(undefined, "+201000000002"), false);
});
