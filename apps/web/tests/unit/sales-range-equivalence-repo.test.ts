/**
 * Audit 2026-12, W2 — the reports page now asks the server for its picked
 * period (?from&to) instead of the whole history, and still applies its own
 * filter: isBetween(saleDate, startOfDay(start), endOfDay(end)). The server
 * range must return exactly the rows that filter keeps — including rows on
 * the boundaries and rows whose timestamp has microseconds past .999 (JS
 * Dates are ms, Postgres keeps µs). Totals must match to the piaster.
 *
 * Real DB (skipped unless DATABASE_URL names a "test" database).
 */
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { db, withTenant } from "@/lib/db";
import { branches, categories, sales, shopSettings, tenantMembers, tenants, users } from "@/lib/db/schema";
import { addProduct } from "@/lib/repo/catalog";
import { listReturns, listSales, recordCartSale, recordReturn } from "@/lib/repo/operations";
import { seedCornerStorePreset } from "@/lib/seeds/cornerstore";
import { endOfDay, isBetween, startOfDay } from "@/lib/utils";

const hasTestDb = /test/i.test(process.env.DATABASE_URL ?? "");
let tenantId: string;
let branchId: string;

// Timestamps chosen around the period 2026-02-10 .. 2026-02-12 (local days).
const start = startOfDay(new Date(2026, 1, 10));
const end = endOfDay(new Date(2026, 1, 12));
const iso = (d: Date) => d.toISOString();
const stamps = [
  `${iso(new Date(start.getTime() - 1))}`, // 1 ms before: out
  `${iso(start)}`, // exactly start: in
  `${iso(new Date(start.getTime() + 3_600_000))}`, // inside
  `${iso(end)}`, // exactly end (.999): in
  `${iso(end).replace(".999Z", ".999700Z")}`, // .999700 µs — JS sees .999: in
  `${iso(new Date(end.getTime() + 1))}`, // 1 ms after: out
];

beforeAll(async () => {
  if (!hasTestDb) return;
  const tag = Math.random().toString(36).slice(2, 8);
  const made = await db.transaction(async (tx) => {
    const [u] = await tx.insert(users).values({ email: `range-${tag}@iso.test`, name: "Range", passwordHash: "x" }).returning({ id: users.id });
    const [t] = await tx.insert(tenants).values({ name: "Range", slug: `range-${tag}` }).returning({ id: tenants.id });
    await tx.execute(sql`select set_config('app.tenant_id', ${t!.id}, true)`);
    const [b] = await tx.insert(branches).values({ tenantId: t!.id, slug: "main", name: "الفرع الرئيسي", isPrimary: true }).returning({ id: branches.id });
    await tx.insert(tenantMembers).values({ tenantId: t!.id, userId: u!.id, role: "owner" });
    await tx.insert(shopSettings).values({ tenantId: t!.id, branchId: b!.id, shopName: "Range" });
    await seedCornerStorePreset(tx, t!.id, b!.id);
    return { tenantId: t!.id, branchId: b!.id, userId: u!.id };
  });
  tenantId = made.tenantId;
  branchId = made.branchId;
  const [cat] = await withTenant(tenantId, (tx) => tx.select({ id: categories.id }).from(categories).where(eq(categories.tenantId, tenantId)).limit(1));
  const { id: productId } = await addProduct(tenantId, branchId, { name: "Range item", categoryId: cat!.id, quantity: 1000, price: 12.35, lowStockThreshold: 0 });
  for (let i = 0; i < stamps.length; i++) {
    await recordCartSale(tenantId, [{ productId, quantity: 1 + i, pricePerUnit: 12.35 }], {
      branchId, recordedByUserId: made.userId, recordedByRole: "owner", paymentMethod: "cash", invoiceId: `INV-RG-${tag}-${i}`,
    });
  }
  const rows = await withTenant(tenantId, (tx) => tx.select({ id: sales.id }).from(sales).where(eq(sales.tenantId, tenantId)).orderBy(sales.quantitySold));
  for (let i = 0; i < rows.length; i++) {
    await recordReturn(tenantId, { saleId: rows[i]!.id, productId, returnedQuantity: 1, reason: "range" });
    await withTenant(tenantId, async (tx) => {
      await tx.execute(sql`update sales set sale_date = ${stamps[i]!}::timestamptz where id = ${rows[i]!.id}`);
      await tx.execute(sql`update returns set return_date = ${stamps[i]!}::timestamptz where sale_id = ${rows[i]!.id}`);
    });
  }
});

describe.skipIf(!hasTestDb)("server date range ≡ the reports page's own filter", () => {
  it("sales: same rows (boundaries and µs edge included) and the same total to the piaster", async () => {
    const all = await listSales(tenantId, branchId);
    const ref = all.filter((s) => isBetween(new Date(s.saleDate), start, end));
    const got = await listSales(tenantId, branchId, start, end);
    expect(got.map((s) => s.id).sort()).toEqual(ref.map((s) => s.id).sort());
    expect(ref).toHaveLength(4); // start, inside, end, end+µs
    const total = (xs: typeof all) => xs.reduce((t, s) => t + s.totalPrice, 0);
    expect(total(got)).toBe(total(ref));
    expect(got.reduce((t, s) => t + s.quantitySold, 0)).toBe(ref.reduce((t, s) => t + s.quantitySold, 0));
  });

  it("returns: same rows, branch-joined path and plain path", async () => {
    for (const b of [branchId, null]) {
      const all = await listReturns(tenantId, b);
      const ref = all.filter((r) => isBetween(new Date(r.returnDate), start, end));
      const got = await listReturns(tenantId, b, start, end);
      expect(got.map((r) => r.id).sort()).toEqual(ref.map((r) => r.id).sort());
      expect(ref).toHaveLength(4);
    }
  });
});

describe.skipIf(!hasTestDb)("recently sold products ≡ the mobile POS loop over 60 days of sales", () => {
  it("same products in the same order (distinct sale times), returned lines included", async () => {
    const { listRecentlySoldProductIds } = await import("@/lib/repo/operations");
    const since = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);
    const [cat] = await withTenant(tenantId, (tx) => tx.select({ id: categories.id }).from(categories).where(eq(categories.tenantId, tenantId)).limit(1));
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) {
      const { id } = await addProduct(tenantId, branchId, { name: `Recent ${i}`, categoryId: cat!.id, quantity: 100, price: 5, lowStockThreshold: 0 });
      ids.push(id);
    }
    const userRow = await withTenant(tenantId, (tx) => tx.select({ id: tenantMembers.userId }).from(tenantMembers).where(eq(tenantMembers.tenantId, tenantId)).limit(1));
    // 30 sales over 8 products, each at a distinct recent time; some returned.
    for (let i = 0; i < 30; i++) {
      const pid = ids[(i * 5) % 8]!;
      await recordCartSale(tenantId, [{ productId: pid, quantity: 1, pricePerUnit: 5 }], {
        branchId, recordedByUserId: userRow[0]!.id, recordedByRole: "owner", paymentMethod: "cash",
        invoiceId: `INV-RC-${i}-${Math.random().toString(36).slice(2, 6)}`,
        customDate: new Date(Date.now() - (30 - i) * 3_600_000),
      });
    }
    await withTenant(tenantId, (tx) => tx.execute(sql`update sales set is_returned = true where tenant_id = ${tenantId} and product_id = ${ids[3]!}`));

    // Old: listSales (newest first) → first occurrence of each product id.
    const lines = await listSales(tenantId, branchId, since);
    const seen = new Set<string>();
    const ref: string[] = [];
    for (const l of lines) if (!seen.has(l.productId)) { seen.add(l.productId); ref.push(l.productId); }
    const got = (await listRecentlySoldProductIds(tenantId, branchId, since, 50)).map((r) => r.productId);
    expect(got).toEqual(ref.slice(0, 50));
    expect(got).toContain(ids[3]); // returned lines still count, as before
  });
});
