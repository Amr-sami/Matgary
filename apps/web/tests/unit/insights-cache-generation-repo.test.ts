/**
 * Audit 2026-12, A7 — the insights caches (dashboard headline stats, overview
 * slices) are invalidated by bumping a per-tenant generation instead of two
 * SCANs over the whole Redis keyspace per sale. A sale must still show up on
 * the very next read, and one tenant's bump must not touch another tenant.
 *
 * Real DB + Redis (skipped unless DATABASE_URL names a "test" database and
 * Redis is configured).
 */
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { db, withTenant } from "@/lib/db";
import { branches, categories, shopSettings, tenantMembers, tenants, users } from "@/lib/db/schema";
import { tenantKey } from "@/lib/cache";
import { redis } from "@/lib/redis";
import { addProduct } from "@/lib/repo/catalog";
import { bustInsightsCache, loadDashboardStats } from "@/lib/repo/insights";
import { recordCartSale } from "@/lib/repo/operations";
import { seedCornerStorePreset } from "@/lib/seeds/cornerstore";

const hasTestDb = /test/i.test(process.env.DATABASE_URL ?? "") && !!redis;
const made: { tenantId: string; branchId: string; userId: string; productId: string }[] = [];

async function seedTenant(label: string) {
  const tag = Math.random().toString(36).slice(2, 8);
  const m = await db.transaction(async (tx) => {
    const [u] = await tx.insert(users).values({ email: `gen-${label}-${tag}@iso.test`, name: "Gen", passwordHash: "x" }).returning({ id: users.id });
    const [t] = await tx.insert(tenants).values({ name: `Gen ${label}`, slug: `gen-${label}-${tag}` }).returning({ id: tenants.id });
    await tx.execute(sql`select set_config('app.tenant_id', ${t!.id}, true)`);
    const [b] = await tx.insert(branches).values({ tenantId: t!.id, slug: "main", name: "الفرع الرئيسي", isPrimary: true }).returning({ id: branches.id });
    await tx.insert(tenantMembers).values({ tenantId: t!.id, userId: u!.id, role: "owner" });
    await tx.insert(shopSettings).values({ tenantId: t!.id, branchId: b!.id, shopName: "Gen" });
    await seedCornerStorePreset(tx, t!.id, b!.id);
    return { tenantId: t!.id, branchId: b!.id, userId: u!.id };
  });
  const [cat] = await withTenant(m.tenantId, (tx) => tx.select({ id: categories.id }).from(categories).where(eq(categories.tenantId, m.tenantId)).limit(1));
  const { id: productId } = await addProduct(m.tenantId, m.branchId, { name: "Gen item", categoryId: cat!.id, quantity: 100, price: 40, lowStockThreshold: 0 });
  return { ...m, productId };
}

const gen = async (tenantId: string) => Number((await redis!.get(tenantKey(tenantId, "insights:gen"))) ?? "0");

beforeAll(async () => {
  if (!hasTestDb) return;
  made.push(await seedTenant("a"), await seedTenant("b"));
});

describe.skipIf(!hasTestDb)("insights cache generation", () => {
  it("a sale is visible on the next dashboard read (bust = generation bump)", async () => {
    const a = made[0]!;
    const before = await loadDashboardStats(a.tenantId, a.branchId);
    const g0 = await gen(a.tenantId);
    await recordCartSale(a.tenantId, [{ productId: a.productId, quantity: 2, pricePerUnit: 40 }], {
      branchId: a.branchId, recordedByUserId: a.userId, recordedByRole: "owner", paymentMethod: "cash",
      invoiceId: `INV-GEN-${Math.random().toString(36).slice(2, 8)}`,
    });
    expect(await gen(a.tenantId)).toBeGreaterThan(g0);
    const after = await loadDashboardStats(a.tenantId, a.branchId);
    expect(after).not.toEqual(before);
    expect(JSON.stringify(after)).toContain("80"); // today's revenue includes the 2 × 40 sale
  });

  it("a repeated read within the TTL is served from cache (same object shape, no recompute needed)", async () => {
    const a = made[0]!;
    const r1 = await loadDashboardStats(a.tenantId, a.branchId);
    const r2 = await loadDashboardStats(a.tenantId, a.branchId);
    expect(r2).toEqual(r1);
  });

  it("one tenant's bump leaves the other tenant's generation untouched", async () => {
    const [a, b] = made as [(typeof made)[0], (typeof made)[0]];
    const gb = await gen(b.tenantId);
    await bustInsightsCache(a.tenantId);
    await bustInsightsCache(a.tenantId);
    expect(await gen(b.tenantId)).toBe(gb);
  });
});

describe("every insights cache key carries the generation", () => {
  it("no tenantKey(…, OVERVIEW_PREFIX | DASHBOARD_STATS_PREFIX, …) without gen", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const src = fs.readFileSync(path.resolve(__dirname, "../../lib/repo/insights.ts"), "utf8");
    const keys = [...src.matchAll(/tenantKey\(\s*tenantId,\s*(OVERVIEW_PREFIX|DASHBOARD_STATS_PREFIX)\s*,([^)]*)\)/g)];
    expect(keys.length).toBeGreaterThanOrEqual(3);
    // bustInsightsCache only bumps the generation: a key without it would
    // never be invalidated (the bug this guard pins: the "awaiting" card).
    expect(keys.filter((k) => !/^\s*gen\b/.test(k[2]!)).map((k) => k[0])).toEqual([]);
  });
});
