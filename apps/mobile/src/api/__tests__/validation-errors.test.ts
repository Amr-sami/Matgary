/**
 * The api-client surfaces the server's 400 contract as typed field errors,
 * and the old `{ error: "<text>" }` shape keeps working.
 * Run: npx tsx --test src/api/__tests__/validation-errors.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { ApiClient, ApiError, readValidationFields, type AuthTokens, type TokenStore } from "@matgary/api-client";

import { fieldErrorsFromServer, validationErrorText } from "../../lib/server-validation";
import type { Translate } from "../../lib/number-field";

const t: Translate = (path, vars) => {
  if (!path.startsWith("common.validation.")) return path;
  const code = path.slice(18);
  if (code === "NOPE") return path;
  return `${code}${vars?.max ? ":" + vars.max : ""}${vars?.decimals ? ":" + vars.decimals : ""}`;
};

const tokens: AuthTokens = { accessToken: "a", refreshToken: "r", expiresAt: Date.now() + 3_600_000 };
const store: TokenStore = { async get() { return tokens; }, async set() {}, async clear() {} };

async function failWith(status: number, body: unknown): Promise<ApiError> {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;
  try {
    const api = new ApiClient({ baseUrl: "http://localhost:3003", tokens: store, getBranchId: () => null });
    await api.request("/api/products", { method: "POST", body: { price: "x" } });
    throw new Error("expected a rejection");
  } catch (e) {
    assert.ok(e instanceof ApiError);
    return e;
  } finally {
    globalThis.fetch = original;
  }
}

test("VALIDATION_ERROR → kind validation, typed fields, server message kept", async () => {
  const e = await failWith(400, {
    error: "VALIDATION_ERROR",
    message: "Use at most 2 digits after the decimal point",
    fields: [
      { path: "price", code: "TOO_MANY_DECIMALS", decimals: 2 },
      { path: "lines.0.quantity", code: "TOO_SMALL", min: 1 },
    ],
  });
  assert.equal(e.kind, "validation");
  assert.equal(e.code, "VALIDATION_ERROR");
  assert.equal(e.isValidationContract, true);
  assert.equal(e.message, "Use at most 2 digits after the decimal point");
  assert.deepEqual(e.fields, [
    { path: "price", code: "TOO_MANY_DECIMALS", decimals: 2 },
    { path: "lines.0.quantity", code: "TOO_SMALL", min: 1 },
  ]);
  assert.deepEqual(e.fieldIssue("lines"), { path: "lines.0.quantity", code: "TOO_SMALL", min: 1 });
  assert.equal(e.fieldIssue("cost"), null);
  // The phone rebuilds the sentence in its own locale from the code.
  assert.equal(validationErrorText(e, t), "TOO_MANY_DECIMALS:2");
});

test("INVALID_JSON → the generic sentence", async () => {
  const e = await failWith(400, { error: "INVALID_JSON", message: "bad" });
  assert.equal(e.fields.length, 0);
  assert.equal(validationErrorText(e, t), "INVALID_JSON");
});

test("old shape { error: '<text>' } still works and is not treated as the contract", async () => {
  const e = await failWith(400, { error: "السعر غير صالح" });
  assert.equal(e.kind, "validation");
  assert.equal(e.code, "السعر غير صالح");
  assert.equal(e.fields.length, 0);
  assert.equal(e.isValidationContract, false);
  assert.equal(validationErrorText(e, t), null);
  const coded = await failWith(400, { error: "INVALID_PHONE" });
  assert.equal(coded.code, "INVALID_PHONE");
  assert.equal(validationErrorText(coded, t), null);
});

test("malformed fields entries are skipped; array paths are joined", () => {
  assert.deepEqual(
    readValidationFields({ fields: [null, { path: "a" }, { path: ["lines", 0, "qty"], code: "NOT_INTEGER", max: "9" }] }),
    [{ path: "lines.0.qty", code: "NOT_INTEGER" }],
  );
  assert.deepEqual(readValidationFields({ error: "X" }), []);
  assert.deepEqual(readValidationFields(null), []);
});

test("fieldErrorsFromServer maps paths to form fields; the rest is kept", () => {
  const e = new ApiError({
    kind: "validation",
    status: 400,
    code: "VALIDATION_ERROR",
    body: {
      error: "VALIDATION_ERROR",
      fields: [
        { path: "price", code: "TOO_LARGE", max: 9999999999.99 },
        { path: "lines.2.unitCost", code: "TOO_MANY_DECIMALS", decimals: 2 },
        { path: "mystery", code: "NOPE" },
      ],
    },
  });
  const { byField, rest } = fieldErrorsFromServer(e, { price: "price", lines: "lines" }, t);
  assert.equal(byField.price, "TOO_LARGE:9999999999.99");
  assert.equal(byField.lines, "TOO_MANY_DECIMALS:2");
  assert.deepEqual(rest, ["INVALID"]);
});

test("a route keeping its own code (INVALID_REQUEST) but sending fields is still rendered per field", async () => {
  const e = await failWith(400, {
    error: "INVALID_REQUEST",
    message: "The maximum is 60",
    fields: [{ path: "label", code: "TOO_LONG", max: 60 }],
  });
  assert.equal(e.code, "INVALID_REQUEST");
  assert.equal(e.message, "The maximum is 60");
  assert.equal(e.isValidationContract, true);
  assert.equal(validationErrorText(e, t), "TOO_LONG:60");
});

test("team username is now a 400 field error (was a 409 Arabic sentence) — both shapes handled", async () => {
  const now = await failWith(400, { error: "VALIDATION_ERROR", message: "x", fields: [{ path: "username", code: "INVALID_FORMAT" }] });
  assert.equal(now.fieldIssue("username")?.code, "INVALID_FORMAT");
  const before = await failWith(409, { error: "اسم المستخدم مستخدم بالفعل" });
  assert.equal(before.kind, "conflict");
  assert.equal(before.fields.length, 0);
});
