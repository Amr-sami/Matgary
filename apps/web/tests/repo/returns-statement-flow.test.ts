// Owner request 2026-12-19: a 5-item invoice for a customer, some items
// returned, then the customer's statement (كشف حساب) must still add up.
// Real Postgres, real repo functions.

import { afterAll, describe, expect, it } from "vitest";

const fx = await import("./payroll-fixtures");
const { recordCartSale, recordReturns } = await import("@/lib/repo/operations");
const { getCustomerLedger, markCustomerAllPaid } = await import("@/lib/repo/customers");
const { settleCustomerPayment } = await import("@/lib/repo/operations");
const { withTenant } = await import("@/lib/db");
const { sales } = await import("@/lib/db/schema");
const { and, inArray } = await import("drizzle-orm");

async function lineIds(saleIds: string[]) {
  const rows = await withTenant(seed.tenantId, (tx) =>
    tx.select({ id: sales.id, productId: sales.productId }).from(sales).where(and(inArray(sales.id, saleIds))),
  );
  return new Map(rows.map((r) => [r.productId, r.id]));
}
async function sell(phone: string, lines: { productId: string; quantity: number; pricePerUnit: number; lineDiscountType?: "percentage" | "fixed"; lineDiscountValue?: number }[], opts: Record<string, unknown>) {
  const r = (await recordCartSale(seed.tenantId, lines, {
    branchId: seed.branchId, customerName: "عميل", customerPhone: phone, recordedByUserId: seed.ownerId, ...opts,
  } as never)) as unknown as { saleIds: string[] };
  return lineIds(r.saleIds);
}

const PHONE = "01011112222";
const seed = await fx.seedPayrollTenant("returns-ledger");
afterAll(() => seed.cleanup());

async function products() {
  const mk = (name: string, price: number) =>
    fx.seedProduct(seed.tenantId, { categoryId: seed.categoryId, branchId: seed.branchId, name, price, cost: price / 2 });
  return {
    A: await mk("A", 100),
    B: await mk("B", 200),
    C: await mk("C", 50),
    D: await mk("D", 300),
    E: await mk("E", 80),
  };
}

describe("returns → customer statement", () => {
  it("deferred 5-item invoice, partial + full-line returns", async () => {
    const p = await products();
    const sale = await recordCartSale(
      seed.tenantId,
      [
        { productId: p.A, quantity: 2, pricePerUnit: 100 },
        { productId: p.B, quantity: 1, pricePerUnit: 200 },
        { productId: p.C, quantity: 3, pricePerUnit: 50 },
        { productId: p.D, quantity: 1, pricePerUnit: 300 },
        { productId: p.E, quantity: 1, pricePerUnit: 80 },
      ],
      {
        branchId: seed.branchId,
        customerName: "عميل تجربة",
        customerPhone: PHONE,
        paymentMethod: "deferred",
        amountPaidNow: 300,
        recordedByUserId: seed.ownerId,
      } as never,
    );
    const before = await getCustomerLedger(seed.tenantId, null, PHONE);
    expect(before?.lifetimeValue).toBe(930);
    expect(before?.outstandingBalance).toBe(630);

    const saleIds = (sale as unknown as { saleIds: string[] }).saleIds;
    const lineOf = async (productId: string) => {
      const { withTenant } = await import("@/lib/db");
      const { sales } = await import("@/lib/db/schema");
      const { and, eq, inArray } = await import("drizzle-orm");
      const [row] = await withTenant(seed.tenantId, (tx) =>
        tx.select({ id: sales.id }).from(sales).where(and(inArray(sales.id, saleIds), eq(sales.productId, productId))),
      );
      return row!.id;
    };
    await recordReturns(
      seed.tenantId,
      [
        { saleId: await lineOf(p.A), productId: p.A, returnedQuantity: 1 },
        { saleId: await lineOf(p.D), productId: p.D, returnedQuantity: 1 },
      ],
      "test",
    );
    const after = await getCustomerLedger(seed.tenantId, null, PHONE);
    // Kept: A×1 (100) + B (200) + C×3 (150) + E (80) = 530; paid 300 → owes 230.
    expect(after?.lifetimeValue).toBe(530);
    expect(after?.outstandingBalance).toBe(230);
    expect(after?.paidBalance).toBe(300);
    // Line A shows the kept piece and the returned one.
    const a = after!.invoices[0]!.lines.find((l) => l.productName === "A")!;
    expect(a.quantity).toBe(1);
    expect(a.returnedQuantity).toBe(1);
    expect(a.lineTotal).toBe(100);

    // Collecting the rest settles the invoice exactly.
    await settleCustomerPayment(seed.tenantId, {
      customerPhone: PHONE, amount: 230, method: "cash", recordedByUserId: seed.ownerId,
    } as never);
    const settled = await getCustomerLedger(seed.tenantId, null, PHONE);
    expect(settled?.outstandingBalance).toBe(0);
    expect(settled?.paidBalance).toBe(530);
    expect(settled?.invoices[0]?.isPaid).toBe(true);
  });

  it("cash invoice: return refunds the returned value, nothing owed", async () => {
    const p = await products();
    const ids = await sell("01022223333", [
      { productId: p.A, quantity: 1, pricePerUnit: 100 },
      { productId: p.B, quantity: 2, pricePerUnit: 200 },
    ], { paymentMethod: "cash" });
    const r = await recordReturns(seed.tenantId, [{ saleId: ids.get(p.B)!, productId: p.B, returnedQuantity: 1 }], "t");
    expect(r.refundAmount).toBe(200);
    const l = await getCustomerLedger(seed.tenantId, null, "01022223333");
    expect(l?.lifetimeValue).toBe(300);
    expect(l?.paidBalance).toBe(300);
    expect(l?.outstandingBalance).toBe(0);
  });

  it("overpaid deferred invoice: payment covers kept items, rest is refunded", async () => {
    const p = await products();
    const ids = await sell("01033334444", [
      { productId: p.B, quantity: 1, pricePerUnit: 200 },
      { productId: p.D, quantity: 1, pricePerUnit: 300 },
    ], { paymentMethod: "deferred", amountPaidNow: 450 });
    const r = await recordReturns(seed.tenantId, [{ saleId: ids.get(p.D)!, productId: p.D, returnedQuantity: 1 }], "t");
    expect(r.refundAmount).toBe(250);
    const l = await getCustomerLedger(seed.tenantId, null, "01033334444");
    expect(l?.lifetimeValue).toBe(200);
    expect(l?.paidBalance).toBe(200);
    expect(l?.outstandingBalance).toBe(0);
  });

  it("mark all paid after a partial return collects only the kept value", async () => {
    const p = await products();
    const ids = await sell("01044445555", [
      { productId: p.C, quantity: 4, pricePerUnit: 50 },
    ], { paymentMethod: "deferred", amountPaidNow: 0 });
    await recordReturns(seed.tenantId, [{ saleId: ids.get(p.C)!, productId: p.C, returnedQuantity: 1 }], "t");
    const m = await markCustomerAllPaid(seed.tenantId, seed.branchId, "01044445555", { recordedByUserId: seed.ownerId });
    expect(m.markedTotal).toBe(150);
    const l = await getCustomerLedger(seed.tenantId, null, "01044445555");
    expect(l?.outstandingBalance).toBe(0);
    expect(l?.paidBalance).toBe(150);
  });

  it("discounted lines return at the discounted price", async () => {
    const p = await products();
    const ids = await sell("01055556666", [
      { productId: p.A, quantity: 2, pricePerUnit: 100, lineDiscountType: "percentage", lineDiscountValue: 10 },
      { productId: p.B, quantity: 1, pricePerUnit: 200 },
    ], { paymentMethod: "deferred", amountPaidNow: 0, orderDiscountType: "fixed", orderDiscountValue: 38 });
    // 180 + 200 = 380, less 38 → 342 (A carries 18 of it → 162).
    const before = await getCustomerLedger(seed.tenantId, null, "01055556666");
    expect(before?.lifetimeValue).toBe(342);
    await recordReturns(seed.tenantId, [{ saleId: ids.get(p.A)!, productId: p.A, returnedQuantity: 1 }], "t");
    const after = await getCustomerLedger(seed.tenantId, null, "01055556666");
    expect(after?.lifetimeValue).toBe(261);
    expect(after?.outstandingBalance).toBe(261);
  });
});
