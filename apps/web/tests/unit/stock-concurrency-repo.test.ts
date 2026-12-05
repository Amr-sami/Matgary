/**
 * Audit 2026-12, B1 — concurrent sales of the same product must never lose
 * a stock decrement. Before the fix, adjustProductStock read the quantity,
 * computed the new value in JS and wrote it back without a row lock: in a
 * local load test 3,594 of 4,849 concurrent decrements were lost.
 *
 * Runs against the real repo and a live test DB (same harness as
 * oversell-repo.test.ts). Needs DATABASE_URL to name a "test" database
 * (skipped otherwise). Creates its own tenant and never truncates.
 */
import { and, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { db, withTenant } from "@/lib/db";
import {
  branches,
  categories,
  productHistory,
  products,
  sales,
  shopSettings,
  tenantMembers,
  tenants,
  users,
} from "@/lib/db/schema";
import { isDomainError } from "@/lib/errors";
import { addProduct } from "@/lib/repo/catalog";
import { recordCartSale, recordReturn, updateSale } from "@/lib/repo/operations";
import { createPurchaseOrder, receivePurchaseOrder } from "@/lib/repo/purchase-orders";
import { addSupplier } from "@/lib/repo/suppliers";
import { seedCornerStorePreset } from "@/lib/seeds/cornerstore";

const url = process.env.DATABASE_URL ?? "";
const hasTestDb = /test/i.test(url);

let tenantId: string;
let branchId: string;
let userId: string;
let categoryId: string;

async function freshProduct(quantity: number): Promise<string> {
  const { id } = await addProduct(tenantId, branchId, {
    name: `Concurrency ${quantity}-${Math.random().toString(36).slice(2, 6)}`,
    categoryId,
    quantity,
    price: 10,
    lowStockThreshold: 0,
  });
  return id;
}

async function stockOf(productId: string) {
  return withTenant(tenantId, async (tx) => {
    const [p] = await tx
      .select({ quantity: products.quantity })
      .from(products)
      .where(and(eq(products.tenantId, tenantId), eq(products.id, productId)));
    const history = await tx
      .select({ delta: productHistory.delta })
      .from(productHistory)
      .where(and(eq(productHistory.tenantId, tenantId), eq(productHistory.productId, productId)));
    const sold = await tx
      .select({ id: sales.id, qty: sales.quantitySold })
      .from(sales)
      .where(and(eq(sales.tenantId, tenantId), eq(sales.productId, productId)));
    return {
      quantity: p?.quantity ?? NaN,
      historySum: history.reduce((s, h) => s + (h.delta ?? 0), 0),
      unitsSold: sold.reduce((s, r) => s + r.qty, 0),
      saleIds: sold.map((r) => r.id),
    };
  });
}

function sell(lines: { productId: string; quantity: number }[], invoiceId: string, allowOversell = false) {
  return recordCartSale(
    tenantId,
    lines.map((l) => ({ ...l, pricePerUnit: 10 })),
    { branchId, recordedByUserId: userId, recordedByRole: "owner", paymentMethod: "cash", invoiceId, allowOversell },
  );
}

const tag = () => Math.random().toString(36).slice(2, 8);

beforeAll(async () => {
  if (!hasTestDb) return;
  const made = await db.transaction(async (tx) => {
    const [u] = await tx
      .insert(users)
      .values({ email: `concurrency-${Date.now()}@iso.test`, name: "Concurrency", passwordHash: "x" })
      .returning({ id: users.id });
    const [t] = await tx
      .insert(tenants)
      .values({ name: "Concurrency", slug: `cnc-${tag()}` })
      .returning({ id: tenants.id });
    await tx.execute(sql`select set_config('app.tenant_id', ${t.id}, true)`);
    const [b] = await tx
      .insert(branches)
      .values({ tenantId: t.id, slug: "main", name: "الفرع الرئيسي", isPrimary: true })
      .returning({ id: branches.id });
    await tx.insert(tenantMembers).values({ tenantId: t.id, userId: u.id, role: "owner" });
    await tx.insert(shopSettings).values({ tenantId: t.id, branchId: b.id, shopName: "Concurrency" });
    await seedCornerStorePreset(tx, t.id, b.id);
    return { tenantId: t.id, userId: u.id, branchId: b.id };
  });
  tenantId = made.tenantId;
  userId = made.userId;
  branchId = made.branchId;
  const cats = await withTenant(tenantId, (tx) =>
    tx.select({ id: categories.id }).from(categories).where(eq(categories.tenantId, tenantId)).limit(1),
  );
  categoryId = cats[0]!.id;
});

describe.skipIf(!hasTestDb)("stock under concurrent sales (B1)", () => {
  it("40 concurrent single-unit sales of one product decrement stock by exactly 40", async () => {
    const productId = await freshProduct(1000);
    const N = 40;
    const results = await Promise.allSettled(
      Array.from({ length: N }, (_, i) => sell([{ productId, quantity: 1 }], `INV-CNC-A-${tag()}-${i}`)),
    );
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(0);
    const s = await stockOf(productId);
    expect(s.unitsSold).toBe(N);
    expect(s.quantity).toBe(1000 - N);
    // Every movement is in the trail: opening quantity minus each sale.
    expect(s.historySum).toBe(s.quantity);
  });

  it("never oversells: 20 concurrent sales against 5 in stock → exactly 5 succeed, the rest INSUFFICIENT_STOCK", async () => {
    const productId = await freshProduct(5);
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) => sell([{ productId, quantity: 1 }], `INV-CNC-B-${tag()}-${i}`)),
    );
    const ok = results.filter((r) => r.status === "fulfilled");
    const refused = results.filter(
      (r) => r.status === "rejected" && isDomainError(r.reason) && r.reason.code === "INSUFFICIENT_STOCK",
    );
    expect(ok).toHaveLength(5);
    expect(refused).toHaveLength(15);
    const s = await stockOf(productId);
    expect(s.quantity).toBe(0);
    expect(s.unitsSold).toBe(5);
    expect(s.historySum).toBe(0);
  });

  it("carts sharing two products in opposite order all complete without deadlock", async () => {
    const a = await freshProduct(500);
    const b = await freshProduct(500);
    const N = 30;
    const results = await Promise.allSettled(
      Array.from({ length: N }, (_, i) =>
        sell(
          i % 2 === 0
            ? [{ productId: a, quantity: 1 }, { productId: b, quantity: 2 }]
            : [{ productId: b, quantity: 2 }, { productId: a, quantity: 1 }],
          `INV-CNC-C-${tag()}-${i}`,
        ),
      ),
    );
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(0);
    expect((await stockOf(a)).quantity).toBe(500 - N);
    expect((await stockOf(b)).quantity).toBe(500 - 2 * N);
  });

  it("concurrent returns and sales on one product keep stock exact", async () => {
    const productId = await freshProduct(100);
    // Ten sales first, so there is something to return.
    for (let i = 0; i < 10; i++) await sell([{ productId, quantity: 1 }], `INV-CNC-D-${tag()}-${i}`);
    const { saleIds } = await stockOf(productId);
    const ops: Promise<unknown>[] = [];
    for (const saleId of saleIds) ops.push(recordReturn(tenantId, { saleId, productId, returnedQuantity: 1, reason: "test" }));
    for (let i = 0; i < 10; i++) ops.push(sell([{ productId, quantity: 1 }], `INV-CNC-E-${tag()}-${i}`));
    const results = await Promise.allSettled(ops);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(0);
    // 100 − 10 sold − 10 sold + 10 returned
    expect((await stockOf(productId)).quantity).toBe(90);
  });
});

describe.skipIf(!hasTestDb)("purchase receive racing sales (B1)", () => {
  it("receiving 10 POs of +5 while 20 sales of 1 run keeps stock exact", async () => {
    const productId = await freshProduct(100);
    const { id: supplierId } = await addSupplier(tenantId, branchId, { name: `Supplier ${tag()}` });
    const poIds: string[] = [];
    for (let i = 0; i < 10; i++) {
      const { id } = await createPurchaseOrder(tenantId, {
        supplierId,
        items: [{ productId, productName: "x", quantity: 5, unitCost: 1 }],
      });
      poIds.push(id);
    }
    const ops: Promise<unknown>[] = [
      ...poIds.map((id) => receivePurchaseOrder(tenantId, id)),
      ...Array.from({ length: 20 }, (_, i) => sell([{ productId, quantity: 1 }], `INV-CNC-P-${tag()}-${i}`)),
    ];
    const results = await Promise.allSettled(ops);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(0);
    // 100 + 10 × 5 received − 20 sold
    expect((await stockOf(productId)).quantity).toBe(130);
  });
});

describe.skipIf(!hasTestDb)("sale edits racing sales (B1)", () => {
  it("10 edits that reduce a sale by 1 while 10 new sales run keep stock exact", async () => {
    const productId = await freshProduct(100);
    // Ten sales of 3 units each, to be edited down to 2.
    for (let i = 0; i < 10; i++) await sell([{ productId, quantity: 3 }], `INV-CNC-U-${tag()}-${i}`);
    const { saleIds } = await stockOf(productId);
    expect((await stockOf(productId)).quantity).toBe(70);
    const ops: Promise<unknown>[] = [
      ...saleIds.map((id) => updateSale(tenantId, id, { quantitySold: 2 })),
      ...Array.from({ length: 10 }, (_, i) => sell([{ productId, quantity: 1 }], `INV-CNC-V-${tag()}-${i}`)),
    ];
    const results = await Promise.allSettled(ops);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(0);
    // 70 + 10 × 1 given back by the edits − 10 new sales
    const s = await stockOf(productId);
    expect(s.quantity).toBe(70);
    expect(s.unitsSold).toBe(10 * 2 + 10);
  });
});

describe.skipIf(!hasTestDb)("concurrent edits of the same sale line (B1)", () => {
  it("5 simultaneous edits of one line from 3 to 2 give back exactly 1 unit", async () => {
    const productId = await freshProduct(50);
    await sell([{ productId, quantity: 3 }], `INV-CNC-W-${tag()}`);
    const { saleIds } = await stockOf(productId);
    expect((await stockOf(productId)).quantity).toBe(47);
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () => updateSale(tenantId, saleIds[0]!, { quantitySold: 2 })),
    );
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(0);
    const s = await stockOf(productId);
    expect(s.unitsSold).toBe(2);
    expect(s.quantity).toBe(48);
  });
});
