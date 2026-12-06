/**
 * Audit 2026-12 follow-up (M2) — the mobile returns list now gets each
 * return's invoice number and unit price from GET /api/returns?withSale=1
 * instead of joining a 90-day-wider /api/sales download on the phone.
 * The attached values must equal the same line's fields in /api/sales,
 * the default response must be unchanged, and refs never cross tenants.
 *
 * Real DB (skipped unless DATABASE_URL names a "test" database).
 */
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

const ctx = vi.hoisted(() => ({ value: null as null | Record<string, unknown> }));
vi.mock("@/lib/api/auth-helpers", () => ({
  requirePermissionAudited: async () => ({ ok: true, ctx: ctx.value }),
  requireTenant: async () => ({ ok: true, ctx: ctx.value }),
}));
vi.mock("@/lib/api/branch-context", () => ({
  resolveBranchFilter: async (c: { branchId: string }) => ({ ok: true, branchId: c.branchId }),
}));

const { db } = await import("@/lib/db");
const { branches, categories, products, sales, returns, tenants, users, tenantMembers } = await import("@/lib/db/schema");
const { GET } = await import("@/app/api/returns/route");
const { listSaleRefs, listSales } = await import("@/lib/repo/operations");

const hasTestDb = /test/i.test(process.env.DATABASE_URL ?? "");
type T = { tenantId: string; branchId: string; saleIds: string[] };
const made: T[] = [];

async function seed(label: string): Promise<T> {
  const tag = Math.random().toString(36).slice(2, 8);
  return db.transaction(async (tx) => {
    const [u] = await tx.insert(users).values({ email: `rw-${label}-${tag}@iso.test`, name: "RW", passwordHash: "x" }).returning({ id: users.id });
    const [t] = await tx.insert(tenants).values({ name: `RW ${label}`, slug: `rw-${label}-${tag}` }).returning({ id: tenants.id });
    await tx.execute(sql`select set_config('app.tenant_id', ${t!.id}, true)`);
    const [b] = await tx.insert(branches).values({ tenantId: t!.id, slug: "main", name: "Main", isPrimary: true }).returning({ id: branches.id });
    await tx.insert(tenantMembers).values({ tenantId: t!.id, userId: u!.id, role: "owner" });
    const [c] = await tx.insert(categories).values({ tenantId: t!.id, branchId: b!.id, key: "c", label: "C", position: 0 }).returning({ id: categories.id });
    const [p] = await tx.insert(products).values({ tenantId: t!.id, branchId: b!.id, categoryId: c!.id, name: "P", quantity: 100, price: "10" }).returning({ id: products.id });
    const prices = ["12.5", "0.01", "999.99", "7"];
    const ss = await tx.insert(sales).values(prices.map((pr, i) => ({
      tenantId: t!.id, branchId: b!.id, productId: p!.id, productName: "P", categoryId: c!.id,
      invoiceId: i === 3 ? null : `INV-${label}-${i}`, quantitySold: 3, pricePerUnit: pr, subtotal: pr, totalPrice: pr,
      saleDate: new Date(Date.now() - (i === 2 ? 400 : i) * 86_400_000),
    }))).returning({ id: sales.id });
    await tx.insert(returns).values(ss.map((s, i) => ({
      tenantId: t!.id, saleId: s.id, productId: p!.id, productName: "P", returnedQuantity: 1 + (i % 2), returnDate: new Date(), reason: "r",
    })));
    return { tenantId: t!.id, branchId: b!.id, saleIds: ss.map((s) => s.id) };
  });
}

async function call(t: T, qs: string) {
  ctx.value = { tenantId: t.tenantId, branchId: t.branchId };
  const res = await GET(new NextRequest(`http://localhost/api/returns${qs}`));
  expect(res.status).toBe(200);
  return JSON.parse(await res.text()).data as Array<Record<string, unknown>>;
}

beforeAll(async () => {
  if (!hasTestDb) return;
  made.push(await seed("a"), await seed("b"));
});

describe.skipIf(!hasTestDb)("GET /api/returns?withSale=1", () => {
  it("attaches exactly the line's invoiceId and pricePerUnit from /api/sales (sale 400 days old included)", async () => {
    const t = made[0]!;
    const rows = await call(t, "?days=31&withSale=1");
    expect(rows).toHaveLength(4);
    const saleRows = JSON.parse(JSON.stringify(await listSales(t.tenantId, t.branchId))) as Array<Record<string, unknown>>;
    const byId = new Map(saleRows.map((s) => [s.id, s]));
    for (const r of rows) {
      const s = byId.get(r.saleId)!;
      expect(r.sale).toEqual(JSON.parse(JSON.stringify({ invoiceId: s.invoiceId, pricePerUnit: s.pricePerUnit })));
    }
    const amounts = rows.map((r) => (r.returnedQuantity as number) * (r.sale as { pricePerUnit: number }).pricePerUnit).sort((a, b) => a - b);
    expect(amounts).toEqual([0.01 * 2, 7 * 2, 12.5, 999.99].sort((a, b) => a - b));
  });

  it("the default response is unchanged (no sale field)", async () => {
    const rows = await call(made[0]!, "?days=31");
    for (const r of rows) expect(r).not.toHaveProperty("sale");
  });

  it("never resolves another tenant's sale", async () => {
    const [a, b] = made as [T, T];
    const refs = await listSaleRefs(b.tenantId, a.saleIds);
    expect(refs.size).toBe(0);
  });
});
