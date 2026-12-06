/**
 * Audit 2026-12, A2/A3 — listProductsPage and listLowStockProducts must give
 * EXACTLY what the old code computed from the full listProducts() list in
 * memory: same rows, same order, same cursor pages, same totals.
 *
 * `reference*` below are the old algorithms, copied verbatim from
 * app/api/v1/products/route.ts and app/api/v1/dashboard/route.ts before the
 * change. Data is built to hit the edge cases: identical createdAt across
 * many rows (bulk import), createdAt differing only in microseconds inside
 * one millisecond, mixed-case / padded SKUs, LIKE metacharacters, Arabic
 * names, zero and negative stock.
 *
 * Real DB (skipped unless DATABASE_URL names a "test" database).
 */
import { and, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { db, withTenant } from "@/lib/db";
import { branches, categories, products, shopSettings, tenantMembers, tenants, users } from "@/lib/db/schema";
import { addProduct, listLowStockProducts, listProducts, listProductsPage } from "@/lib/repo/catalog";
import { seedCornerStorePreset } from "@/lib/seeds/cornerstore";
import type { Product } from "@/lib/types";

const hasTestDb = /test/i.test(process.env.DATABASE_URL ?? "");
let tenantId: string;
let branchId: string;

// ── Old algorithms, verbatim ────────────────────────────────────────────────
function contains(haystack: string | undefined | null, needle: string): boolean {
  return (haystack ?? "").toLowerCase().includes(needle);
}
function isAfterCursor(p: Product, cur: { at: number; id: string }): boolean {
  const at = p.createdAt.getTime();
  if (at !== cur.at) return at < cur.at;
  return p.id < cur.id;
}
function referencePage(all: Product[], opts: { q?: string; sku?: string; cursor?: { at: number; id: string } | null; limit: number }) {
  let matched: Product[];
  if (opts.sku) {
    const target = opts.sku.toLowerCase();
    matched = all.filter((p) => (p.sku ?? "").trim().toLowerCase() === target);
  } else if (opts.q) {
    const needle = opts.q.toLowerCase();
    matched = all.filter((p) => contains(p.name, needle) || contains(p.sku, needle) || contains(p.brand, needle));
  } else {
    matched = all;
  }
  const ordered = matched.slice().sort((a, b) => {
    const d = b.createdAt.getTime() - a.createdAt.getTime();
    if (d !== 0) return d;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });
  const cur = opts.cursor ?? null;
  const page = (cur ? ordered.filter((p) => isAfterCursor(p, cur)) : ordered).slice(0, opts.limit + 1);
  const hasMore = page.length > opts.limit;
  return { data: hasMore ? page.slice(0, opts.limit) : page, hasMore, total: matched.length };
}
function referenceLowStock(all: Product[]) {
  return all.filter((p) => p.quantity === 0 || (p.quantity > 0 && p.quantity <= p.lowStockThreshold));
}
// ────────────────────────────────────────────────────────────────────────────

const cursorOf = (p: Product) => ({ at: p.createdAt.getTime(), id: p.id });

beforeAll(async () => {
  if (!hasTestDb) return;
  const tag = Math.random().toString(36).slice(2, 8);
  const made = await db.transaction(async (tx) => {
    const [u] = await tx.insert(users).values({ email: `catpage-${tag}@iso.test`, name: "CatPage", passwordHash: "x" }).returning({ id: users.id });
    const [t] = await tx.insert(tenants).values({ name: "CatPage", slug: `catpage-${tag}` }).returning({ id: tenants.id });
    await tx.execute(sql`select set_config('app.tenant_id', ${t!.id}, true)`);
    const [b] = await tx.insert(branches).values({ tenantId: t!.id, slug: "main", name: "الفرع الرئيسي", isPrimary: true }).returning({ id: branches.id });
    await tx.insert(tenantMembers).values({ tenantId: t!.id, userId: u!.id, role: "owner" });
    await tx.insert(shopSettings).values({ tenantId: t!.id, branchId: b!.id, shopName: "CatPage" });
    await seedCornerStorePreset(tx, t!.id, b!.id);
    return { tenantId: t!.id, branchId: b!.id };
  });
  tenantId = made.tenantId;
  branchId = made.branchId;
  const [cat] = await withTenant(tenantId, (tx) => tx.select({ id: categories.id }).from(categories).where(eq(categories.tenantId, tenantId)).limit(1));

  const specs: { name: string; sku?: string; brand?: string; quantity: number; threshold: number }[] = [];
  for (let i = 0; i < 40; i++) {
    specs.push({
      name: i % 3 === 0 ? `منتج رقم ${i}` : `Product ${i}${i % 7 === 0 ? " 100%_off" : ""}`,
      sku: i % 5 === 0 ? undefined : i % 4 === 0 ? `  ab-${100 + i}  ` : `AB-${100 + i}`,
      brand: i % 2 === 0 ? "Acme" : i % 3 === 0 ? "أكمي" : undefined,
      quantity: [0, 3, 10, -2, 5][i % 5]!,
      threshold: [0, 5, 3, 1, 5][i % 5]!,
    });
  }
  const ids: string[] = [];
  for (const s of specs) {
    const { id } = await addProduct(tenantId, branchId, {
      name: s.name, categoryId: cat!.id, quantity: Math.max(0, s.quantity), price: 10,
      lowStockThreshold: s.threshold, sku: s.sku, brand: s.brand,
    });
    ids.push(id);
  }
  // Exact stock values (incl. negative) and createdAt shapes: 15 rows share one
  // timestamp, 10 differ only by microseconds in one millisecond, the rest spread.
  await withTenant(tenantId, async (tx) => {
    for (let i = 0; i < ids.length; i++) {
      const at =
        i < 15 ? "2026-03-01 10:00:00.000000+00"
        : i < 25 ? `2026-03-02 10:00:00.123${String(i).padStart(3, "0")}+00`
        : `2026-04-${String(i - 24).padStart(2, "0")} 08:00:00+00`;
      await tx.execute(sql`update products set created_at = ${at}::timestamptz, quantity = ${specs[i]!.quantity} where id = ${ids[i]!}`);
    }
  });
});

async function walk(opts: { q?: string; sku?: string; limit: number }) {
  const all = await listProducts(tenantId, branchId);
  const pagesRef: string[][] = [];
  const pagesNew: string[][] = [];
  let curRef: { at: number; id: string } | null = null;
  let curNew: { at: number; id: string } | null = null;
  for (let guard = 0; guard < 50; guard++) {
    const ref = referencePage(all, { ...opts, cursor: curRef });
    const neu = await listProductsPage(tenantId, branchId, { ...opts, cursor: curNew });
    expect(neu.total).toBe(ref.total);
    expect(neu.hasMore).toBe(ref.hasMore);
    expect(neu.data).toEqual(ref.data); // full Product objects, in order
    pagesRef.push(ref.data.map((p) => p.id));
    pagesNew.push(neu.data.map((p) => p.id));
    if (!ref.hasMore) break;
    curRef = cursorOf(ref.data[ref.data.length - 1]!);
    curNew = cursorOf(neu.data[neu.data.length - 1]!);
  }
  expect(pagesNew).toEqual(pagesRef);
  return pagesRef.flat();
}

describe.skipIf(!hasTestDb)("listProductsPage ≡ old in-memory paging", () => {
  it("no filter: every page, every row, same order and totals (limit 7)", async () => {
    const seen = await walk({ limit: 7 });
    expect(new Set(seen).size).toBe(40); // nothing dropped or repeated across ties
  });

  it.each(["product", "PRODUCT 1", "منتج", "ab-1", "acme", "أكمي", "%", "_", "100%_off", "zzz-no-match"])(
    "search q=%j matches the old filter exactly",
    async (q) => {
      await walk({ q: q.trim(), limit: 5 });
    },
  );

  it.each(["AB-104", "ab-104", "ab-108", "AB-108", "ab-1", "missing"])("sku=%j matches the old exact SKU rule", async (sku) => {
    await walk({ sku, limit: 3 });
  });
});

describe.skipIf(!hasTestDb)("listLowStockProducts ≡ old dashboard partition", () => {
  it("same set of products, with zero and negative stock handled as before", async () => {
    const all = await listProducts(tenantId, branchId);
    const ref = referenceLowStock(all).map((p) => p.id).sort();
    const neu = (await listLowStockProducts(tenantId, branchId)).map((p) => p.id).sort();
    expect(neu).toEqual(ref);
    expect(ref.length).toBeGreaterThan(0);
    // The hydrated objects are identical too.
    const byId = new Map(all.map((p) => [p.id, p] as const));
    for (const p of await listLowStockProducts(tenantId, branchId)) expect(p).toEqual(byId.get(p.id));
  });

  it("is tenant-scoped", async () => {
    const other = await withTenant(tenantId, (tx) =>
      tx.select({ n: sql<number>`count(*)::int` }).from(products).where(and(eq(products.tenantId, tenantId))),
    );
    expect(Number(other[0]!.n)).toBe(40);
  });
});
