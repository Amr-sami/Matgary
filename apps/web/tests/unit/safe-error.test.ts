/**
 * SEC-24 — 500s (and catch-all 4xx) never carry DB / driver / runtime text.
 * Intentional, localised app messages still reach the UI.
 */
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/auth-helpers", () => ({
  requireTenantWithBranch: vi.fn(async () => ({
    ok: true,
    ctx: { tenantId: "t", branchId: "b", userId: "u", role: "owner", permissions: [] },
  })),
}));
const repo = vi.hoisted(() => ({ grantCredit: vi.fn() }));
vi.mock("@/lib/repo/loyalty", () => repo);
vi.mock("@/lib/repo/activity", () => ({ logActivity: vi.fn() }));

import {
  internalErrorResponse,
  isInternalError,
  publicErrorMessage,
  redactErrorForLog,
} from "@/lib/api/safe-error";
import { handleRouteError } from "@/lib/collections/route-helpers";
import { POST as creditPOST } from "@/app/api/customers/by-phone/[phone]/credit/route";

const PHONE = "+201000000101";
function drizzleError() {
  const cause = Object.assign(new Error('duplicate key value violates unique constraint "customers_pk"'), {
    code: "23505",
    constraint: "customers_pk",
  });
  return Object.assign(
    new Error(`Failed query: insert into "customers" ("phone","name") values ($1, $2)\nparams: ${PHONE},Secret Name`),
    { cause },
  );
}

describe("classification", () => {
  it.each([
    drizzleError(),
    Object.assign(new Error("boom"), { code: "40001" }),
    new TypeError("Cannot read properties of undefined (reading 'id')"),
    new Error("connect ECONNREFUSED 10.0.0.5:5432"),
    new Error('relation "x" does not exist'),
    "a string",
    { message: "object" },
    new Error("x".repeat(400)),
  ])("internal: %#", (e) => expect(isInternalError(e)).toBe(true));

  it.each([new Error("الكمية غير كافية"), new Error("INVALID_TOTP"), new Error("هذا العميل غير موجود")])(
    "user-facing: %#",
    (e) => expect(isInternalError(e)).toBe(false),
  );

  it("publicErrorMessage keeps app messages, hides driver text", () => {
    expect(publicErrorMessage(new Error("الكمية غير كافية"), "خطأ")).toBe("الكمية غير كافية");
    expect(publicErrorMessage(drizzleError(), "خطأ")).toBe("خطأ");
  });

  it("redactErrorForLog drops bound params but keeps SQLSTATE and constraint", () => {
    const r = redactErrorForLog(drizzleError());
    expect(JSON.stringify(r)).not.toContain(PHONE);
    expect(JSON.stringify(r)).not.toContain("Secret Name");
    expect(r).toMatchObject({ code: "23505", constraint: "customers_pk" });
  });
});

describe("responses", () => {
  it("internalErrorResponse: generic body with a request id", async () => {
    const res = internalErrorResponse(drizzleError(), "test.failed");
    const body = await res.json();
    expect(res.status).toBe(500);
    expect(Object.keys(body).sort()).toEqual(["error", "requestId"]);
    expect(body.error).toBe("INTERNAL");
    expect(JSON.stringify(body)).not.toMatch(/insert|customers|params|23505/);
  });

  it("collections handleRouteError no longer returns `detail`", async () => {
    const res = handleRouteError(drizzleError(), "GET /api/collections");
    const text = await res.text();
    expect(res.status).toBe(500);
    expect(text).not.toContain("Failed query");
    expect(text).not.toContain(PHONE);
  });

  it("credit route: a DB failure is a generic message; an app error still shows", async () => {
    const call = () =>
      creditPOST(
        new NextRequest("http://localhost/x", { method: "POST", body: JSON.stringify({ amountEgp: 10, reason: "manual adjustment" }) }),
        { params: Promise.resolve({ phone: "01000000101" }) },
      );
    repo.grantCredit.mockRejectedValueOnce(drizzleError());
    const r1 = await call();
    const t1 = await r1.text();
    expect(JSON.parse(t1)).toEqual({ error: "خطأ" });
    expect(t1).not.toContain("Failed query");
    expect(t1).not.toContain(PHONE);
    repo.grantCredit.mockRejectedValueOnce(new Error("رصيد العميل لا يكفي"));
    expect(await (await call()).json()).toEqual({ error: "رصيد العميل لا يكفي" });
  });
});
