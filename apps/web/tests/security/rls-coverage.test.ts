/**
 * SEC-18 — every table that holds tenant data is ENABLE + FORCE row-level
 * security, every tenant policy denies on an unset OR empty setting (NULLIF
 * guard), and under one tenant's context no other tenant's row is visible
 * in ANY such table. Also the narrowly-scoped policies (token lookup,
 * bootstrap tables, financial_categories globals) behave as documented in
 * migration 0082.
 *
 * Real DB (skipped unless DATABASE_URL names a "test" database). Catalogue
 * queries run as the superuser (DATABASE_URL); behaviour runs as the app
 * role through lib/db.
 */
import postgres from "postgres";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db, withTenant, withTokenLookup, withUserScope } from "@/lib/db";
import {
  billingPayLinks,
  branches,
  financialCategories,
  inventoryCounts,
  tenantMembers,
  tenants,
  users,
} from "@/lib/db/schema";

const url = process.env.DATABASE_URL ?? "";
const hasTestDb = /test/i.test(url);
const su = hasTestDb ? postgres(url, { max: 1 }) : (null as unknown as ReturnType<typeof postgres>);
afterAll(async () => {
  if (hasTestDb) await su.end();
});

const tag = () => Math.random().toString(36).slice(2, 8);
async function makeShop(name: string) {
  return db.transaction(async (tx) => {
    const [u] = await tx.insert(users).values({ email: `rls-${tag()}-${Date.now()}@sec.test`, passwordHash: "x" }).returning({ id: users.id });
    const [t] = await tx.insert(tenants).values({ name, slug: `rls-${tag()}` }).returning({ id: tenants.id });
    await tx.execute(sql`select set_config('app.tenant_id', ${t.id}, true)`);
    const [b] = await tx.insert(branches).values({ tenantId: t.id, slug: "main", name, isPrimary: true }).returning({ id: branches.id });
    await tx.insert(tenantMembers).values({ tenantId: t.id, userId: u.id, role: "owner" });
    return { tenantId: t.id, userId: u.id, branchId: b.id };
  });
}

// Tables with tenant data that legitimately have no tenant_id column are
// listed with the column their policy keys on.
const KEYED_ON_ID = new Set(["tenants"]);

let A: { tenantId: string; userId: string; branchId: string };
let B: { tenantId: string; userId: string; branchId: string };

beforeAll(async () => {
  if (!hasTestDb) return;
  A = await makeShop("RLS A");
  B = await makeShop("RLS B");
  // A few rows in the tables 0082 newly covers, owned by A.
  await withTenant(A.tenantId, async (tx) => {
    await tx.insert(inventoryCounts).values({ tenantId: A.tenantId, scopeKind: "all", createdByUserId: A.userId });
    await tx.insert(billingPayLinks).values({ tenantId: A.tenantId, tokenHash: `rls-${tag()}`.padEnd(64, "a"), reason: "test", expiresAt: new Date(Date.now() + 86_400_000) });
  });
});

describe.skipIf(!hasTestDb)("SEC-18 RLS coverage", () => {
  it("every table with a tenant_id column (and tenants) is ENABLE + FORCE RLS with at least one policy", async () => {
    const rows = await su<{ relname: string; rls: boolean; force: boolean; policies: number }[]>`
      SELECT c.relname, c.relrowsecurity AS rls, c.relforcerowsecurity AS force,
             (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r'
         AND (c.relname = 'tenants' OR EXISTS (
               SELECT 1 FROM information_schema.columns col
                WHERE col.table_schema = 'public' AND col.table_name = c.relname AND col.column_name = 'tenant_id'))`;
    expect(rows.length).toBeGreaterThan(60);
    const gaps = rows.filter((r) => !r.rls || !r.force || r.policies === 0).map((r) => r.relname);
    expect(gaps).toEqual([]);
  });

  it("every policy that reads app.tenant_id has the NULLIF empty-setting guard", async () => {
    const rows = await su<{ tbl: string; pol: string; qual: string | null; chk: string | null }[]>`
      SELECT pol.polrelid::regclass::text AS tbl, pol.polname AS pol,
             pg_get_expr(pol.polqual, pol.polrelid) AS qual, pg_get_expr(pol.polwithcheck, pol.polrelid) AS chk
        FROM pg_policy pol`;
    const unguarded = rows.filter((r) =>
      [r.qual, r.chk].some((e) => e != null && e.includes("app.tenant_id") && !/NULLIF\(current_setting\('app\.tenant_id'/.test(e)),
    );
    expect(unguarded.map((r) => `${r.tbl}.${r.pol}`)).toEqual([]);
  });

  it("under tenant B, no row of any other tenant is visible in ANY tenant table", async () => {
    const tables = await su<{ relname: string }[]>`
      SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r'
         AND (c.relname = 'tenants' OR EXISTS (
               SELECT 1 FROM information_schema.columns col
                WHERE col.table_schema = 'public' AND col.table_name = c.relname AND col.column_name = 'tenant_id'))`;
    const leaks: string[] = [];
    await withTenant(B.tenantId, async (tx) => {
      for (const { relname } of tables) {
        const col = KEYED_ON_ID.has(relname) ? "id" : "tenant_id";
        // financial_categories: global (NULL-tenant) system rows are readable by design.
        const extra = relname === "financial_categories" ? sql` AND ${sql.identifier(col)} IS NOT NULL` : sql``;
        const [r] = (await tx.execute(
          sql`SELECT count(*)::int AS n FROM ${sql.identifier(relname)} WHERE ${sql.identifier(col)} IS DISTINCT FROM ${B.tenantId}::uuid${extra}`,
        )) as unknown as Array<{ n: number }>;
        if (r!.n > 0) leaks.push(`${relname}:${r!.n}`);
      }
    });
    expect(leaks).toEqual([]);
  });

  it("strict tables show nothing with no tenant set; bootstrap tables serve pre-tenant lookups only through a named scope", async () => {
    const [ic] = (await db.execute(sql`SELECT count(*)::int AS n FROM inventory_counts`)) as unknown as Array<{ n: number }>;
    expect(ic!.n).toBe(0);
    const [pl] = (await db.execute(sql`SELECT count(*)::int AS n FROM billing_pay_links`)) as unknown as Array<{ n: number }>;
    expect(pl!.n).toBe(0);
    // SEC-18 residual (0088): with nothing set, bootstrap tables are closed
    // too; login / JWT callback reads membership through the user scope.
    const bare = await db.select({ t: tenantMembers.tenantId }).from(tenantMembers).where(eq(tenantMembers.userId, A.userId));
    expect(bare).toEqual([]);
    const m = await withUserScope(A.userId, (tx) =>
      tx.select({ t: tenantMembers.tenantId }).from(tenantMembers).where(eq(tenantMembers.userId, A.userId)),
    );
    expect(m.map((r) => r.t)).toEqual([A.tenantId]);
    const t = await withTenant(A.tenantId, (tx) => tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, A.tenantId)));
    expect(t).toHaveLength(1);
  });

  it("bootstrap tables are strict once a tenant is set (no cross-tenant member or tenant row)", async () => {
    const rows = await withTenant(B.tenantId, (tx) =>
      tx.select({ t: tenantMembers.tenantId }).from(tenantMembers).where(eq(tenantMembers.userId, A.userId)),
    );
    expect(rows).toEqual([]);
    const ts = await withTenant(B.tenantId, (tx) => tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, A.tenantId)));
    expect(ts).toEqual([]);
    await expect(
      withTenant(B.tenantId, (tx) => tx.insert(tenantMembers).values({ tenantId: A.tenantId, userId: B.userId, role: "staff" })),
    ).rejects.toThrow();
  });

  it("token lookup sees exactly the row whose hash is presented, and cannot write", async () => {
    const [own] = await withTenant(A.tenantId, (tx) => tx.select({ h: billingPayLinks.tokenHash, id: billingPayLinks.id }).from(billingPayLinks).limit(1));
    const hit = await withTokenLookup(own!.h, (tx) => tx.select({ id: billingPayLinks.id }).from(billingPayLinks));
    expect(hit.map((r) => r.id)).toEqual([own!.id]);
    const miss = await withTokenLookup("f".repeat(64), (tx) => tx.select({ id: billingPayLinks.id }).from(billingPayLinks));
    expect(miss).toEqual([]);
    const upd = await withTokenLookup(own!.h, (tx) =>
      tx.update(billingPayLinks).set({ reason: "hijack" }).where(eq(billingPayLinks.id, own!.id)).returning({ id: billingPayLinks.id }),
    );
    expect(upd).toEqual([]);
  });

  it("financial_categories: globals readable, but the app role can no longer insert / update / delete a NULL-tenant row", async () => {
    await expect(
      withTenant(A.tenantId, (tx) =>
        tx.insert(financialCategories).values({ tenantId: null, slug: `x-${tag()}`, nameEn: "x", nameAr: "x", kind: "expense", isSystem: false } as never),
      ),
    ).rejects.toThrow();
    const globals = await withTenant(A.tenantId, (tx) =>
      tx.select({ id: financialCategories.id }).from(financialCategories).where(sql`${financialCategories.tenantId} IS NULL`),
    );
    if (globals.length > 0) {
      const changed = await withTenant(A.tenantId, (tx) =>
        tx.update(financialCategories).set({ nameEn: "tampered" }).where(eq(financialCategories.id, globals[0]!.id)).returning({ id: financialCategories.id }),
      );
      expect(changed).toEqual([]);
      const deleted = await withTenant(A.tenantId, (tx) =>
        tx.delete(financialCategories).where(eq(financialCategories.id, globals[0]!.id)).returning({ id: financialCategories.id }),
      );
      expect(deleted).toEqual([]);
    }
  });

  it("an empty app.tenant_id (setting reverted on a pooled connection) denies instead of erroring", async () => {
    const out = await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', '', true)`);
      return (await tx.execute(sql`SELECT
        (SELECT count(*)::int FROM ai_operations) AS a,
        (SELECT count(*)::int FROM money_movements) AS b,
        (SELECT count(*)::int FROM ai_knowledge_documents) AS c,
        (SELECT count(*)::int FROM ai_import_sessions) AS d`)) as unknown as Array<Record<string, number>>;
    });
    expect(out[0]).toEqual({ a: 0, b: 0, c: 0, d: 0 });
  });
});
