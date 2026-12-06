/**
 * Audit 2026-12, A5/W2 — the web customers page now gets only customer-bearing
 * lines plus two server-side diagnostics instead of the full sales history.
 * Everything the page shows must be identical: per-customer aggregates
 * (totals, outstanding to the piaster), the "sales with a customer" count, the
 * non-returned total, the latest sale, and each customer's invoice list.
 *
 * Real DB (skipped unless DATABASE_URL names a "test" database).
 */
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { db, withTenant } from "@/lib/db";
import { branches, categories, sales, shopSettings, tenantMembers, tenants, users } from "@/lib/db/schema";
import { buildCustomerAggregatesGeneric } from "@/lib/customers";
import { addProduct } from "@/lib/repo/catalog";
import { getCustomerPageData } from "@/lib/repo/customer-records";
import { listSales, recordCartSale } from "@/lib/repo/operations";
import { seedCornerStorePreset } from "@/lib/seeds/cornerstore";
import type { Sale } from "@/lib/types";
import { OWNER_SALE_AUTHORITY } from "./helpers/sale-authority";

const hasTestDb = /test/i.test(process.env.DATABASE_URL ?? "");
let tenantId: string;
let branchId: string;
let userId: string;

const project = (s: Sale) => ({
  id: s.id, invoiceId: s.invoiceId, productId: s.productId, productName: s.productName, category: s.category,
  totalPrice: s.totalPrice, saleDate: s.saleDate, isReturned: s.isReturned, customerName: s.customerName,
  customerPhone: s.customerPhone, paymentMethod: s.paymentMethod, isPaid: s.isPaid, amountPaid: s.amountPaid,
});
type Rec = ReturnType<typeof project>;

// The page's derivations, verbatim (app/customers/page.tsx, CustomerRow.tsx).
const salesWithCustomer = (records: Rec[]) =>
  records.filter((s) => !s.isReturned && ((s.customerName || "").trim() || (s.customerPhone || "").trim())).length;
const totalActive = (records: Rec[]) => records.filter((s) => !s.isReturned).length;
const latest = (records: Rec[]) =>
  [...records].filter((s) => !s.isReturned).sort((a, b) => b.saleDate.getTime() - a.saleDate.getTime())[0];
function invoicesFor(records: Rec[], key: string) {
  const filtered = records.filter((s) => {
    if (s.isReturned) return false;
    const name = (s.customerName || "").trim();
    const phone = (s.customerPhone || "").trim();
    return (phone || `name:${name.toLowerCase()}`) === key;
  });
  const map = new Map<string, Rec[]>();
  for (const s of filtered) {
    const id = s.invoiceId || s.id;
    map.set(id, [...(map.get(id) || []), s]);
  }
  return Array.from(map.entries())
    .map(([id, lines]) => ({ id, total: lines.reduce((t, l) => t + l.totalPrice, 0), isPaid: lines.every((l) => l.isPaid !== false), ids: lines.map((l) => l.id).sort() }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

beforeAll(async () => {
  if (!hasTestDb) return;
  const tag = Math.random().toString(36).slice(2, 8);
  const made = await db.transaction(async (tx) => {
    const [u] = await tx.insert(users).values({ email: `custrec-${tag}@iso.test`, name: "CustRec", passwordHash: "x" }).returning({ id: users.id });
    const [t] = await tx.insert(tenants).values({ name: "CustRec", slug: `custrec-${tag}` }).returning({ id: tenants.id });
    await tx.execute(sql`select set_config('app.tenant_id', ${t!.id}, true)`);
    const [b] = await tx.insert(branches).values({ tenantId: t!.id, slug: "main", name: "الفرع الرئيسي", isPrimary: true }).returning({ id: branches.id });
    await tx.insert(tenantMembers).values({ tenantId: t!.id, userId: u!.id, role: "owner" });
    await tx.insert(shopSettings).values({ tenantId: t!.id, branchId: b!.id, shopName: "CustRec" });
    await seedCornerStorePreset(tx, t!.id, b!.id);
    return { tenantId: t!.id, branchId: b!.id, userId: u!.id };
  });
  ({ tenantId, branchId, userId } = made);
  const [cat] = await withTenant(tenantId, (tx) => tx.select({ id: categories.id }).from(categories).where(eq(categories.tenantId, tenantId)).limit(1));
  const { id: productId } = await addProduct(tenantId, branchId, { name: "CR item", categoryId: cat!.id, quantity: 10_000, price: 37.5, lowStockThreshold: 0 });

  const customers: { name?: string; phone?: string }[] = [
    { name: "أحمد", phone: "+201000000001" }, { name: "Mona" }, { phone: "+201000000003" },
    { name: "mona" }, {}, {}, { name: "أحمد", phone: "+201000000001" },
  ];
  for (let i = 0; i < 42; i++) {
    const c = customers[i % customers.length]!;
    const deferred = i % 3 === 0;
    await recordCartSale(
      tenantId,
      [{ productId, quantity: 1 + (i % 4), pricePerUnit: 37.5 + (i % 5) * 0.25 }],
      {
        branchId, recordedByUserId: userId, authority: OWNER_SALE_AUTHORITY, recordedByRole: "owner",
        paymentMethod: deferred ? "deferred" : "cash", amountPaidNow: deferred ? (i % 2) * 20.13 : undefined,
        customerName: c.name, customerPhone: c.phone, invoiceId: `INV-CR-${tag}-${Math.floor(i / 2)}`,
        customDate: new Date(Date.UTC(2026, 0, 1 + i, 10)),
      },
    );
  }
  // Edge rows the app can hold: whitespace-only name, returned lines.
  await withTenant(tenantId, async (tx) => {
    const all = await tx.select({ id: sales.id }).from(sales).where(eq(sales.tenantId, tenantId)).orderBy(sales.saleDate);
    await tx.update(sales).set({ customerName: "   ", customerPhone: null }).where(eq(sales.id, all[4]!.id));
    for (const k of [1, 9, 20, 33]) await tx.update(sales).set({ isReturned: true }).where(eq(sales.id, all[k]!.id));
  });
});

describe.skipIf(!hasTestDb)("customers page data ≡ full-history derivation", () => {
  it("aggregates, counts, latest sale and every customer's invoices are identical", async () => {
    const full = (await listSales(tenantId, branchId)).map(project); // old: all=1
    const page = await getCustomerPageData(tenantId, branchId);
    const recs = page.records.map(project);

    expect(buildCustomerAggregatesGeneric(recs)).toEqual(buildCustomerAggregatesGeneric(full));
    expect(salesWithCustomer(recs)).toBe(salesWithCustomer(full));
    expect(page.totalActiveSales).toBe(totalActive(full));
    expect(page.latestSale!.saleDate.getTime()).toBe(latest(full)!.saleDate.getTime());
    expect(page.latestSale!.id).toBe(latest(full)!.id);
    for (const c of buildCustomerAggregatesGeneric(full)) {
      expect(invoicesFor(recs, c.key)).toEqual(invoicesFor(full, c.key));
    }
    // Sanity: the case is not trivial — returns, walk-ins and dues exist.
    expect(full.length).toBeGreaterThan(recs.length);
    expect(buildCustomerAggregatesGeneric(full).some((c) => c.outstandingBalance > 0)).toBe(true);
  });
});
