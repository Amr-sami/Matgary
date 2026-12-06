/**
 * Input-validation pass (server) — catalog, counts, POS sale / cart / edit,
 * returns, settlement and customer credit. Real route handlers; auth and the
 * repo writers are faked so each case proves (a) a bad value is a 400
 * VALIDATION_ERROR with the right field + code and never reaches the repo,
 * and (b) a good value reaches the repo with exactly the same stored value as
 * before the pass (Arabic-Indic / Persian digits arrive as the same number).
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const C = vi.hoisted(() => ({
  T: "11111111-1111-4111-8111-111111111111",
  U: "22222222-2222-4222-8222-222222222222",
  B: "33333333-3333-4333-8333-333333333333",
  P: "44444444-4444-4444-8444-444444444444",
  CAT: "55555555-5555-4555-8555-555555555555",
  S: "66666666-6666-4666-8666-666666666666",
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
vi.mock("@/lib/api/tenant-rate-limit", () => ({ checkTenantRateLimit: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/repo/activity", () => ({ logActivity: vi.fn() }));
vi.mock("@/lib/notifications/dispatch", () => ({ fanoutEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/repo/catalog", () => ({
  addProduct: vi.fn(async () => ({ id: C.P })),
  updateProduct: vi.fn(async () => true),
  deleteProduct: vi.fn(async () => true),
  listProducts: vi.fn(async () => []),
  adjustProductQuantity: vi.fn(async () => 7),
  bulkUpdateProducts: vi.fn(async () => undefined),
  bulkDeleteProducts: vi.fn(async () => undefined),
}));
vi.mock("@/lib/repo/inventory-counts", () => ({
  upsertLine: vi.fn(async () => ({ ok: 1 })),
  deleteLine: vi.fn(async () => undefined),
  InventoryCountConflictError: class extends Error {},
}));
vi.mock("@/lib/repo/operations", () => ({
  recordCartSale: vi.fn(async () => ({
    saleIds: ["s1"], invoiceId: "INV-1", lines: [{ quantity: 1 }], total: 1, paymentMethod: "cash",
    customerName: null, customerPhone: null, note: null, oversold: [], collectionIds: [],
  })),
  findCartSaleByIdempotencyKey: vi.fn(async () => null),
  recordSale: vi.fn(async () => ({ id: "s1", invoiceId: "INV-1" })),
  updateSale: vi.fn(async () => undefined),
  voidSale: vi.fn(async () => undefined),
  getSaleById: vi.fn(async () => ({ id: C.S, discountType: "fixed", discountValue: 150 })),
  recordReturn: vi.fn(async () => ({ returnId: "r1" })),
  listReturns: vi.fn(async () => []),
  listSaleRefs: vi.fn(async () => []),
  listSales: vi.fn(async () => []),
  listSalesPage: vi.fn(async () => ({})),
  listRecentlySoldProductIds: vi.fn(async () => []),
  settleCustomerPayment: vi.fn(async () => ({ applied: 1, saleIds: [] })),
  SettlementError: class extends Error {},
}));
vi.mock("@/lib/repo/loyalty", () => ({ grantCredit: vi.fn(async () => ({ credit: 10 })) }));

import * as catalog from "@/lib/repo/catalog";
import * as counts from "@/lib/repo/inventory-counts";
import * as ops from "@/lib/repo/operations";
import * as loyalty from "@/lib/repo/loyalty";
import { POST as createProduct } from "@/app/api/products/route";
import { PATCH as patchProduct } from "@/app/api/products/[id]/route";
import { POST as adjustProduct } from "@/app/api/products/[id]/adjust/route";
import { PATCH as bulkProducts } from "@/app/api/products/bulk/route";
import { PUT as countLine } from "@/app/api/inventory-counts/[id]/lines/[productId]/route";
import { POST as cart } from "@/app/api/sales/cart/route";
import { POST as recordSaleRoute } from "@/app/api/sales/route";
import { PATCH as editSale } from "@/app/api/sales/[id]/route";
import { POST as returnRoute } from "@/app/api/returns/route";
import { POST as settle } from "@/app/api/sales/settle/route";
import { POST as credit } from "@/app/api/customers/by-phone/[phone]/credit/route";
import { INT4_MAX, MONEY_STORAGE_MAX } from "@/lib/validation/schemas";

const req = (body: unknown, opts: { raw?: string; cookie?: string; method?: string } = {}) =>
  new NextRequest("http://localhost/api/x", {
    method: opts.method ?? "POST",
    body: opts.raw ?? JSON.stringify(body),
    headers: { "content-type": "application/json", ...(opts.cookie ? { cookie: opts.cookie } : {}) },
  });
const id = (v: string) => ({ params: Promise.resolve({ id: v }) });

async function expectField(res: Response, path: string, code: string, extra: Record<string, unknown> = {}) {
  expect(res.status).toBe(400);
  const body = await res.json();
  expect(body.error).toBe("VALIDATION_ERROR");
  expect(typeof body.message).toBe("string");
  expect(body.message.length).toBeGreaterThan(0);
  expect(body.fields).toEqual(expect.arrayContaining([{ path, code, ...extra }]));
  // Raw zod English never leaks.
  expect(JSON.stringify(body)).not.toMatch(/Too small|Too big|Invalid input|expected/i);
  return body;
}

const product = (over: Record<string, unknown> = {}) => ({
  name: "Shirt", categoryId: C.CAT, quantity: 5, price: 120.5, costPrice: 80, lowStockThreshold: 3, ...over,
});

beforeEach(() => vi.clearAllMocks());

describe("products (inventory §1)", () => {
  it("happy path: identical stored values; Arabic-Indic, Persian and ٫ digits fold to the same numbers", async () => {
    expect((await createProduct(req(product()))).status).toBe(201);
    expect(vi.mocked(catalog.addProduct).mock.calls[0][2]).toMatchObject({ price: 120.5, costPrice: 80, quantity: 5, lowStockThreshold: 3, name: "Shirt" });
    expect((await createProduct(req(product({ price: "١٢٠٫٥", costPrice: "۸۰", quantity: "٥", name: "  Shirt  " })))).status).toBe(201);
    expect(vi.mocked(catalog.addProduct).mock.calls[1][2]).toMatchObject({ price: 120.5, costPrice: 80, quantity: 5, name: "Shirt" });
  });

  it("decimal comma vs thousands follow the shared rule", async () => {
    await createProduct(req(product({ price: "12,5" })));
    await createProduct(req(product({ price: "1,250.75" })));
    expect(vi.mocked(catalog.addProduct).mock.calls.map((c) => (c[2] as { price: number }).price)).toEqual([12.5, 1250.75]);
    await expectField(await createProduct(req(product({ price: "1,2,3" }))), "price", "NOT_A_NUMBER");
  });

  it("price 0 and opening stock 0 stay accepted (server business rules unchanged)", async () => {
    expect((await createProduct(req(product({ price: 0, quantity: 0, lowStockThreshold: 0 })))).status).toBe(201);
  });

  it("rejects > 2 decimals, negatives, junk, empty, whitespace, overflow and fractional quantities", async () => {
    await expectField(await createProduct(req(product({ price: 12.345 }))), "price", "TOO_MANY_DECIMALS", { decimals: 2 });
    await expectField(await createProduct(req(product({ price: -1 }))), "price", "NEGATIVE");
    await expectField(await createProduct(req(product({ price: "abc" }))), "price", "NOT_A_NUMBER");
    await expectField(await createProduct(req(product({ price: "" }))), "price", "REQUIRED");
    await expectField(await createProduct(req(product({ price: "   " }))), "price", "REQUIRED");
    await expectField(await createProduct(req(product({ price: 1e11 }))), "price", "TOO_LARGE", { max: MONEY_STORAGE_MAX });
    await expectField(await createProduct(req(product({ quantity: 1.5 }))), "quantity", "NOT_INTEGER");
    await expectField(await createProduct(req(product({ quantity: INT4_MAX + 1 }))), "quantity", "TOO_LARGE", { max: INT4_MAX });
    await expectField(await createProduct(req(product({ name: "x".repeat(201) }))), "name", "TOO_LONG", { max: 200 });
    await expectField(await createProduct(req(product({ name: "   " }))), "name", "REQUIRED", { min: 1 });
    expect(catalog.addProduct).not.toHaveBeenCalled();
  });

  it("unreadable JSON is a 400 VALIDATION_ERROR (body read as null), never a 500", async () => {
    const res = await createProduct(req(null, { raw: "{oops" }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("VALIDATION_ERROR");
  });

  it("a foreign image URL is a field error (was a hard-coded Arabic string)", async () => {
    const url = `/api/uploads/product-image/${C.CAT}/products/abc.png`;
    await expectField(await createProduct(req(product({ imageUrl: url }))), "imageUrl", "INVALID_VALUE");
  });

  it("message is localised: Arabic by default, English with the locale cookie", async () => {
    const ar = await (await createProduct(req(product({ quantity: 1.5 })))).json();
    expect(ar.message).toMatch(/[؀-ۿ]/);
    const en = await (await createProduct(req(product({ quantity: 1.5 }), { cookie: "NEXT_LOCALE=en" }))).json();
    expect(en.message).toBe("Enter a whole number");
  });

  it("PATCH and bulk use the same money / integer rules", async () => {
    expect((await patchProduct(req({ price: "٩٩٫٩٩", costPrice: null }, { method: "PATCH" }), id(C.P))).status).toBe(200);
    expect(vi.mocked(catalog.updateProduct).mock.calls[0][2]).toMatchObject({ price: 99.99, costPrice: null });
    await expectField(await patchProduct(req({ lowStockThreshold: 2.5 }, { method: "PATCH" }), id(C.P)), "lowStockThreshold", "NOT_INTEGER");
    await expectField(await bulkProducts(req({ ids: [C.P], patch: { price: 1.001 } }, { method: "PATCH" })), "patch.price", "TOO_MANY_DECIMALS", { decimals: 2 });
    expect(catalog.bulkUpdateProducts).not.toHaveBeenCalled();
  });

  it("stock adjust: signed integer in the int4 range (going below 0 is not decided here — rule 9)", async () => {
    expect((await adjustProduct(req({ delta: "-٣" }), id(C.P))).status).toBe(200);
    expect(vi.mocked(catalog.adjustProductQuantity).mock.calls[0][2]).toBe(-3);
    expect((await adjustProduct(req({ delta: 5 }), id(C.P))).status).toBe(200);
    expect(vi.mocked(catalog.adjustProductQuantity).mock.calls[1][2]).toBe(5);
    await expectField(await adjustProduct(req({ delta: 2.5 }), id(C.P)), "delta", "NOT_INTEGER");
    await expectField(await adjustProduct(req({ delta: 3_000_000_000 }), id(C.P)), "delta", "TOO_LARGE", { max: INT4_MAX });
    await expectField(await adjustProduct(req({ delta: -3_000_000_000 }), id(C.P)), "delta", "TOO_SMALL", { min: -INT4_MAX });
    expect(catalog.adjustProductQuantity).toHaveBeenCalledTimes(2);
  });
});

describe("inventory counts (§2)", () => {
  const ctx = { params: Promise.resolve({ id: C.S, productId: C.P }) };
  it("counted qty: Arabic digits accepted, decimals / over the 1,000,000 cap refused", async () => {
    expect((await countLine(req({ countedQty: "١٢", source: "manual" }, { method: "PUT" }), { params: Promise.resolve({ id: C.S, productId: C.P }) })).status).toBe(200);
    expect(vi.mocked(counts.upsertLine).mock.calls[0][3]).toMatchObject({ countedQty: 12 });
    await expectField(await countLine(req({ countedQty: 1.5, source: "manual" }, { method: "PUT" }), ctx), "countedQty", "NOT_INTEGER");
    await expectField(
      await countLine(req({ countedQty: 1_000_001, source: "manual" }, { method: "PUT" }), { params: Promise.resolve({ id: C.S, productId: C.P }) }),
      "countedQty", "TOO_LARGE", { max: 1_000_000 },
    );
  });
});

describe("POS cart / single sale / edit (§3)", () => {
  const line = (over: Record<string, unknown> = {}) => ({ productId: C.P, quantity: 2, pricePerUnit: 50, ...over });

  it("happy path: same lines and options reach recordCartSale", async () => {
    const res = await cart(req({
      lines: [line({ lineDiscountType: "percentage", lineDiscountValue: 10 })],
      options: { orderDiscountType: "fixed", orderDiscountValue: 5, amountPaidNow: "٢٠", applyCreditEgp: 0, paymentMethod: "deferred" },
    }));
    expect(res.status).toBe(201);
    const [, lines, opts] = vi.mocked(ops.recordCartSale).mock.calls[0];
    expect(lines).toEqual([{ productId: C.P, quantity: 2, pricePerUnit: 50, lineDiscountType: "percentage", lineDiscountValue: 10 }]);
    expect(opts).toMatchObject({ orderDiscountType: "fixed", orderDiscountValue: 5, amountPaidNow: 20, applyCreditEgp: 0 });
  });

  it("percentage discount > 100 is refused (line and order); a fixed discount above 100 is not", async () => {
    await expectField(await cart(req({ lines: [line({ lineDiscountType: "percentage", lineDiscountValue: 101 })] })), "lines.0.lineDiscountValue", "TOO_LARGE", { max: 100 });
    await expectField(await cart(req({ lines: [line()], options: { orderDiscountType: "percentage", orderDiscountValue: 150 } })), "options.orderDiscountValue", "TOO_LARGE", { max: 100 });
    expect(ops.recordCartSale).not.toHaveBeenCalled();
    expect((await cart(req({ lines: [line()], options: { orderDiscountType: "fixed", orderDiscountValue: 150 } }))).status).toBe(201);
    expect((await cart(req({ lines: [line({ lineDiscountType: "percentage", lineDiscountValue: 100 })] }))).status).toBe(201);
  });

  it("quantity must be a whole number ≥ 1; price ≤ 2 dp and within the existing 10,000,000 cap", async () => {
    await expectField(await cart(req({ lines: [line({ quantity: 1.5 })] })), "lines.0.quantity", "NOT_INTEGER");
    await expectField(await cart(req({ lines: [line({ quantity: 0 })] })), "lines.0.quantity", "TOO_SMALL", { min: 1 });
    await expectField(await cart(req({ lines: [line({ pricePerUnit: 10.555 })] })), "lines.0.pricePerUnit", "TOO_MANY_DECIMALS", { decimals: 2 });
    await expectField(await cart(req({ lines: [line({ pricePerUnit: 10_000_001 })] })), "lines.0.pricePerUnit", "TOO_LARGE", { max: 10_000_000 });
    await expectField(await cart(req({ lines: [line()], options: { redeemPoints: 2.5 } })), "options.redeemPoints", "NOT_INTEGER");
    await expectField(await cart(req({ lines: [line()], options: { applyCreditEgp: 1_000_001 } })), "options.applyCreditEgp", "TOO_LARGE", { max: 1_000_000 });
    await expectField(
      await cart(req({ lines: [line()], options: { collectionParts: [{ accountId: C.CAT, amount: 0 }] } })),
      "options.collectionParts.0.amount", "TOO_SMALL", { min: 0.01 },
    );
    expect(ops.recordCartSale).not.toHaveBeenCalled();
  });

  it("an invalid customer phone is still dropped, not refused (rule 13, offline queue)", async () => {
    expect((await cart(req({ lines: [line()], options: { customerPhone: "123" } }))).status).toBe(201);
    expect(vi.mocked(ops.recordCartSale).mock.calls[0][2]).toMatchObject({ customerPhone: undefined });
  });

  it("single-sale POST caps percentage discounts too", async () => {
    await expectField(await recordSaleRoute(req({ productId: C.P, quantitySold: 1, pricePerUnit: 10, discountType: "percentage", discountValue: 100.5 })), "discountValue", "TOO_LARGE", { max: 100 });
    expect((await recordSaleRoute(req({ productId: C.P, quantitySold: "۲", pricePerUnit: "10.50" }))).status).toBe(201);
    expect(vi.mocked(ops.recordSale).mock.calls[0][1]).toMatchObject({ quantitySold: 2, pricePerUnit: 10.5 });
  });

  it("sale edit: the effective type decides the cap (stored type fills in); a note-only edit is not re-checked", async () => {
    // Stored sale: fixed 150.
    expect((await editSale(req({ note: "x" }, { method: "PATCH" }), id(C.S))).status).toBe(200);
    await expectField(await editSale(req({ discountType: "percentage" }, { method: "PATCH" }), id(C.S)), "discountValue", "TOO_LARGE", { max: 100 });
    await expectField(await editSale(req({ discountType: "percentage", discountValue: 120 }, { method: "PATCH" }), id(C.S)), "discountValue", "TOO_LARGE", { max: 100 });
    expect((await editSale(req({ discountType: "percentage", discountValue: 25 }, { method: "PATCH" }), id(C.S))).status).toBe(200);
    expect(vi.mocked(ops.updateSale).mock.calls[1][2]).toMatchObject({ discountType: "percentage", discountValue: 25 });
    await expectField(await editSale(req({ quantitySold: 0 }, { method: "PATCH" }), id(C.S)), "quantitySold", "TOO_SMALL", { min: 1 });
    await expectField(await editSale(req({ pricePerUnit: 1.234 }, { method: "PATCH" }), id(C.S)), "pricePerUnit", "TOO_MANY_DECIMALS", { decimals: 2 });
  });
});

describe("returns (§4)", () => {
  it("returned quantity is a whole number ≥ 1; reason is trimmed and ≤ 500", async () => {
    expect((await returnRoute(req({ saleId: C.S, productId: C.P, returnedQuantity: "١", reason: "  damaged " }))).status).toBe(201);
    expect(vi.mocked(ops.recordReturn).mock.calls[0][1]).toMatchObject({ returnedQuantity: 1, reason: "damaged" });
    await expectField(await returnRoute(req({ saleId: C.S, productId: C.P, returnedQuantity: 1.5, reason: "" })), "returnedQuantity", "NOT_INTEGER");
    await expectField(await returnRoute(req({ saleId: C.S, productId: C.P, returnedQuantity: 1, reason: "x".repeat(501) })), "reason", "TOO_LONG", { max: 500 });
  });
});

describe("settlement and customer credit (§5)", () => {
  it("settle amount: > 0, ≤ 2 dp, existing 10,000,000 cap; Arabic digits fold", async () => {
    expect((await settle(req({ customerPhone: "01001234567", amount: "٢٥٠٫٧٥", method: "cash" }))).status).toBe(200);
    expect(vi.mocked(ops.settleCustomerPayment).mock.calls[0][1]).toMatchObject({ amount: 250.75 });
    await expectField(await settle(req({ customerPhone: "01001234567", amount: 0, method: "cash" })), "amount", "TOO_SMALL", { min: 0.01 });
    await expectField(await settle(req({ customerPhone: "01001234567", amount: 1.005, method: "cash" })), "amount", "TOO_MANY_DECIMALS", { decimals: 2 });
    await expectField(await settle(req({ customerPhone: "01001234567", amount: 10_000_000.01, method: "cash" })), "amount", "TOO_LARGE", { max: 10_000_000 });
  });

  it("credit: signed, ≤ 2 dp, storage ceiling, never 0", async () => {
    const ctx = { params: Promise.resolve({ phone: "01001234567" }) };
    expect((await credit(req({ amountEgp: "-٥٠", reason: "refund" }), ctx)).status).toBe(200);
    expect(vi.mocked(loyalty.grantCredit).mock.calls[0][3]).toBe(-50);
    expect((await credit(req({ amountEgp: 25.5, reason: "gift" }), { params: Promise.resolve({ phone: "01001234567" }) })).status).toBe(200);
    expect(vi.mocked(loyalty.grantCredit).mock.calls[1][3]).toBe(25.5);
    const p = () => ({ params: Promise.resolve({ phone: "01001234567" }) });
    await expectField(await credit(req({ amountEgp: 0, reason: "zero" }), p()), "amountEgp", "INVALID");
    await expectField(await credit(req({ amountEgp: 1.234, reason: "dp" }), p()), "amountEgp", "TOO_MANY_DECIMALS", { decimals: 2 });
    await expectField(await credit(req({ amountEgp: 1e11, reason: "big" }), p()), "amountEgp", "TOO_LARGE", { max: MONEY_STORAGE_MAX });
    await expectField(await credit(req({ amountEgp: -1e11, reason: "big" }), p()), "amountEgp", "TOO_SMALL", { min: -MONEY_STORAGE_MAX });
    await expectField(await credit(req({ amountEgp: 5, reason: " a " }), p()), "reason", "TOO_SHORT", { min: 2 });
    expect(loyalty.grantCredit).toHaveBeenCalledTimes(2);
  });
});
