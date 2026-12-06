/**
 * Input-validation pass (server) — 2FA / OTP digit folding, team usernames,
 * admin plans, CSV product import cells, AI import (products adapter) cells,
 * AI finance-write amounts.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const C = vi.hoisted(() => ({
  T: "11111111-1111-4111-8111-111111111111",
  U: "22222222-2222-4222-8222-222222222222",
  B: "33333333-3333-4333-8333-333333333333",
}));

vi.mock("@/lib/api/auth-helpers", () => {
  const ctx = { userId: C.U, tenantId: C.T, branchId: C.B, role: "owner", permissions: [], walls: [], allowedBranchIds: [] };
  const ok = async () => ({ ok: true, ctx });
  return {
    requireTenant: vi.fn(ok),
    requireTenantWithBranch: vi.fn(ok),
    requirePermission: vi.fn(ok),
    requirePermissionWithBranch: vi.fn(ok),
    requirePermissionAudited: vi.fn(ok),
    forbidDuringImpersonation: vi.fn(async () => null),
  };
});
vi.mock("@/lib/admin/permissions", () => ({
  requirePermission: vi.fn(async () => ({ ok: true, session: { adminId: "a1" } })),
}));
vi.mock("@/lib/admin/plans", async (orig) => ({ ...(await orig<object>()), patchPlan: vi.fn(async () => ({ key: "m1" })) }));
vi.mock("@/lib/repo/password-reset-code", async (orig) => ({
  ...(await orig<object>()),
  verifyResetCode: vi.fn(async () => ({ ok: true, resetToken: "t".repeat(40) })),
}));
vi.mock("@/lib/ratelimit", async (orig) => ({ ...(await orig<object>()), rateLimit: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/repo/team", async (orig) => ({ ...(await orig<object>()), addTeamMember: vi.fn(async () => ({ userId: "u", loginEmail: "x@y" })) }));
vi.mock("@/lib/repo/activity", () => ({ logActivity: vi.fn() }));
vi.mock("next/headers", async (orig) => ({
  ...(await orig<object>()),
  headers: vi.fn(async () => new Headers({ "x-forwarded-for": "10.9.9.9" })),
}));
vi.mock("@/lib/repo/catalog", async (orig) => ({
  ...(await orig<object>()),
  listCategories: vi.fn(async () => []),
  findProductBySku: vi.fn(async () => []),
}));

import * as resetCode from "@/lib/repo/password-reset-code";
import * as plans from "@/lib/admin/plans";
import { verifyTotp } from "@/lib/totp";
import { totpCode } from "../unit/_totp";
import { foldDigitCode, foldDigitCodeIfNumeric } from "@/lib/validation/request-rules";
import { POST as verifyCode } from "@/app/api/account/password/verify-code/route";
import { POST as createTeamMember } from "@/app/api/team/route";
import { PATCH as patchPlanRoute } from "@/app/api/admin/plans/[key]/route";
import { previewImport } from "@/lib/repo/product-import";
import { getAdapter } from "@/lib/ai/import/adapters/products";

const req = (body: unknown, method = "POST") =>
  new NextRequest("http://localhost/api/x", { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });

beforeEach(() => vi.clearAllMocks());

const SECRET = "JBSWY3DPEHPK3PXP";
const toArabic = (s: string) => s.replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[Number(d)]);
const toPersian = (s: string) => s.replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]);

describe("2FA / TOTP / OTP codes fold Arabic and Persian digits (§11)", () => {
  it("verifyTotp accepts the same code typed in Arabic-Indic or Persian digits, with spaces", () => {
    const now = Math.floor(Date.now() / 1000);
    const code = totpCode(SECRET, now);
    expect(verifyTotp(code, SECRET, now)).toBe(true);
    expect(verifyTotp(toArabic(code), SECRET, now)).toBe(true);
    expect(verifyTotp(toPersian(`${code.slice(0, 3)} ${code.slice(3)}`), SECRET, now)).toBe(true);
  });

  it("letters are never dropped to make a code fit", () => {
    const now = Math.floor(Date.now() / 1000);
    const code = totpCode(SECRET, now);
    expect(verifyTotp(`${code.slice(0, 3)}a${code.slice(3)}`, SECRET, now)).toBe(false);
    expect(verifyTotp("12345", SECRET, now)).toBe(false);
  });

  it("recovery codes pass through untouched; numeric codes fold", () => {
    expect(foldDigitCodeIfNumeric("ab12c-3d4e5")).toBe("ab12c-3d4e5");
    expect(foldDigitCodeIfNumeric("١٢٣ ٤٥٦")).toBe("123456");
    expect(foldDigitCode("۱۲۳-۴۵۶")).toBe("123456");
  });

  it("password-reset verify-code: an Arabic-keypad code reaches the verifier as Latin digits", async () => {
    const res = await verifyCode(req({ email: " a@b.co ", code: "١٢٣٤٥٦" }));
    expect(res.status).toBe(200);
    expect(vi.mocked(resetCode.verifyResetCode)).toHaveBeenCalledWith("a@b.co", "123456");
    const bad = await verifyCode(req({ email: "a@b.co", code: "12a456" }));
    expect(bad.status).toBe(400);
    expect(resetCode.verifyResetCode).toHaveBeenCalledTimes(1);
  });
});

describe("team (§9) — username rule now in the request schema", () => {
  const base = { displayName: "Ali", password: "secret-pass-1", branchId: C.B };
  it("a username outside [a-z0-9._-]{2,40} is a 400 field error (was a 409 Arabic sentence from the repo)", async () => {
    const res = await createTeamMember(req({ ...base, username: "على" }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("VALIDATION_ERROR");
    expect(body.fields).toEqual([{ path: "username", code: "INVALID_FORMAT" }]);
  });

  it("upper case is folded like the repo always did (not refused)", async () => {
    const res = await createTeamMember(req({ ...base, username: " Ahmed " }));
    // Reaches the branch check (fake tenant → INVALID_BRANCH), i.e. passed validation.
    expect((await res.json()).error).not.toBe("VALIDATION_ERROR");
  });
});

describe("admin plans (§13)", () => {
  it("a fractional or oversized monthly price keeps INVALID_PRICE and gains fields", async () => {
    const res = await patchPlanRoute(req({ monthlyEgp: 99.5 }, "PATCH"), { params: Promise.resolve({ key: "m1" }) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe("INVALID_PRICE");
    expect(body.fields).toEqual([{ path: "monthlyEgp", code: "NOT_INTEGER" }]);
    expect(plans.patchPlan).not.toHaveBeenCalled();
  });

  it("other fields answer VALIDATION_ERROR; a valid price still reaches patchPlan unchanged", async () => {
    const res = await patchPlanRoute(req({ sortOrder: 1000 }, "PATCH"), { params: Promise.resolve({ key: "m1" }) });
    expect((await res.json()).error).toBe("VALIDATION_ERROR");
    await patchPlanRoute(req({ monthlyEgp: "٢٤٩" }, "PATCH"), { params: Promise.resolve({ key: "m1" }) });
    expect(vi.mocked(plans.patchPlan).mock.calls[0][0]).toMatchObject({ patch: { monthlyEgp: 249 } });
  });
});

describe("CSV product import cells (§1)", () => {
  const ctx = { tenantId: C.T, branchId: C.B, actorUserId: null };
  const preview = (price: string, quantity: string) =>
    previewImport(ctx, `sku,name,category,price,quantity\nSKU-1,Shirt,,${price},${quantity}\n`);
  const fieldErrors = async (price: string, quantity: string) =>
    (await preview(price, quantity)).plans[0].errors.map((e) => e.field).filter((f) => f === "price" || f === "quantity");

  it("Arabic-Indic / Persian digits and ٫ are read as numbers", async () => {
    expect(await fieldErrors("١٢٠٫٥", "۵")).toEqual([]);
    expect(await fieldErrors('"1,250.75"', "3")).toEqual([]);
  });

  it("more than 2 decimals of money or a fractional quantity is a row error (never rounded / truncated)", async () => {
    expect(await fieldErrors("12.345", "3")).toEqual(["price"]);
    expect(await fieldErrors("12.5", "2.5")).toEqual(["quantity"]);
    expect(await fieldErrors("-1", "3")).toEqual(["price"]);
    expect(await fieldErrors("abc", "")).toEqual(["price", "quantity"]);
  });
});

describe("AI import products adapter (§1) — F5 pipeline untouched, cells validated", () => {
  const adapter = getAdapter("product");
  const run = (normalised: Record<string, unknown>) =>
    adapter.validateAndResolve({
      rowIndex: 1,
      raw: {},
      normalised,
      ctx: { tenantId: C.T, userId: C.U, branchId: null, locale: "en" },
      seenSkus: new Set(),
    });

  // The fake tenant has no categories, so a category error is expected; only
  // the numeric cells matter here.
  const numericErrors = (row: { errors: { field: string }[] }) =>
    row.errors.filter((e) => ["quantity", "price", "costPrice", "lowStockThreshold", "wholesalePrice"].includes(e.field));

  it("mapRow folds Arabic digits and the shared comma rule; junk stays null (missing, as before)", () => {
    const out = adapter.mapRow({ Q: "٥", P: "12,5", C: "abc" }, { quantity: "Q", price: "P", costPrice: "C" });
    expect(out).toMatchObject({ quantity: 5, price: 12.5, costPrice: null });
  });

  it("a fractional quantity is a hard error (it used to be floored); > 2 dp money too", async () => {
    const mapped = adapter.mapRow({ Q: "2.7", P: "10.555" }, { quantity: "Q", price: "P" });
    expect(mapped).toMatchObject({ quantity: "2.7", price: "10.555" });
    const row = await run({ name: "Shirt", ...mapped });
    expect(row.status).toBe("invalid");
    expect(row.errors.map((e) => [e.field, e.code])).toEqual(
      expect.arrayContaining([["quantity", "NOT_INTEGER"], ["price", "TOO_MANY_DECIMALS"]]),
    );
  });

  it("an edited preview cell (update-row) given as an Arabic-digit string becomes the same number", async () => {
    const row = await run({ name: "Shirt", quantity: "٣", price: "٤٩٫٥٠" });
    expect(row.normalised).toMatchObject({ quantity: 3, price: 49.5 });
    expect(numericErrors(row)).toEqual([]);
  });

  it("a valid numeric row keeps exactly the same values", async () => {
    const row = await run({ name: "Shirt", quantity: 4, price: 99.99 });
    expect(row.normalised).toMatchObject({ quantity: 4, price: 99.99 });
    expect(numericErrors(row)).toEqual([]);
  });
});
