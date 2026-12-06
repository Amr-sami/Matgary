/**
 * Audit 2026-12 (found during P2 cron review) — materializeDueRecurringExpenses
 * runs from the cron AND on every GET /api/expenses. It read the due templates
 * without a lock, so two calls at the same moment could both spawn the same
 * period's expense and debit the supplier twice. Concurrent calls must spawn
 * each due period exactly once and debit the supplier exactly once.
 *
 * Finding: the unique index expenses_recurring_child_unique_idx already
 * prevents a duplicate row (the losing transaction rolls back, supplier debit
 * included), but the losing call then FAILS — on GET /api/expenses that is a
 * 500. With the templates locked, a concurrent call waits and skips instead.
 *
 * Real DB (skipped unless DATABASE_URL names a "test" database).
 */
import { and, eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { db, withTenant } from "@/lib/db";
import { branches, expenses, shopSettings, suppliers, tenantMembers, tenants, users } from "@/lib/db/schema";
import { materializeDueRecurringExpenses } from "@/lib/repo/expenses";
import { addSupplier } from "@/lib/repo/suppliers";

const hasTestDb = /test/i.test(process.env.DATABASE_URL ?? "");
let tenantId: string;
let branchId: string;

beforeAll(async () => {
  if (!hasTestDb) return;
  const tag = Math.random().toString(36).slice(2, 8);
  const made = await db.transaction(async (tx) => {
    const [u] = await tx.insert(users).values({ email: `recur-${tag}@iso.test`, name: "Recur", passwordHash: "x" }).returning({ id: users.id });
    const [t] = await tx.insert(tenants).values({ name: "Recur", slug: `recur-${tag}` }).returning({ id: tenants.id });
    await tx.execute(sql`select set_config('app.tenant_id', ${t!.id}, true)`);
    const [b] = await tx.insert(branches).values({ tenantId: t!.id, slug: "main", name: "الفرع الرئيسي", isPrimary: true }).returning({ id: branches.id });
    await tx.insert(tenantMembers).values({ tenantId: t!.id, userId: u!.id, role: "owner" });
    await tx.insert(shopSettings).values({ tenantId: t!.id, branchId: b!.id, shopName: "Recur" });
    return { tenantId: t!.id, branchId: b!.id };
  });
  tenantId = made.tenantId;
  branchId = made.branchId;
});

async function template(supplierId: string, periodsDue: number) {
  const due = new Date();
  due.setMonth(due.getMonth() - (periodsDue - 1));
  due.setDate(due.getDate() - 1);
  const [row] = await withTenant(tenantId, (tx) =>
    tx
      .insert(expenses)
      .values({
        tenantId, branchId, title: "Rent", amount: "1234.56", category: "rent", date: due,
        isRecurring: true, recurrencePeriod: "monthly", nextOccurrenceDate: due, supplierId,
      })
      .returning({ id: expenses.id }),
  );
  return row!.id;
}

describe.skipIf(!hasTestDb)("recurring expenses under concurrency", () => {
  it.each([1, 2, 3, 4, 5])("stress round %i: 40 concurrent runs over 5 templates spawn each period exactly once", async () => {
    const sups: string[] = [];
    const tpls: string[] = [];
    for (let i = 0; i < 5; i++) {
      const { id } = await addSupplier(tenantId, branchId, { name: `L${i}-${Math.random().toString(36).slice(2, 6)}` });
      sups.push(id);
      tpls.push(await template(id, 1));
    }
    const runs = await Promise.allSettled(Array.from({ length: 40 }, () => materializeDueRecurringExpenses(tenantId)));
    // No run may fail: the losing side of a race must skip, not error (the
    // GET /api/expenses path calls this too and does not catch).
    expect(runs.filter((r) => r.status === "rejected")).toHaveLength(0);
    for (let i = 0; i < 5; i++) {
      const children = await withTenant(tenantId, (tx) =>
        tx.select({ id: expenses.id }).from(expenses).where(and(eq(expenses.tenantId, tenantId), eq(expenses.parentExpenseId, tpls[i]!))),
      );
      expect(children).toHaveLength(1);
      const [s] = await withTenant(tenantId, (tx) => tx.select({ balance: suppliers.balance }).from(suppliers).where(eq(suppliers.id, sups[i]!)));
      expect(Number(s!.balance)).toBeCloseTo(-1234.56, 2);
    }
  });

  it("8 concurrent runs spawn each due period once and debit the supplier once (to the piaster)", async () => {
    const { id: supplierId } = await addSupplier(tenantId, branchId, { name: `Landlord ${Math.random().toString(36).slice(2, 6)}` });
    const tplId = await template(supplierId, 2); // two monthly periods due
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => materializeDueRecurringExpenses(tenantId)));
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(0);
    const children = await withTenant(tenantId, (tx) =>
      tx.select({ id: expenses.id }).from(expenses).where(and(eq(expenses.tenantId, tenantId), eq(expenses.parentExpenseId, tplId))),
    );
    expect(children).toHaveLength(2);
    const [s] = await withTenant(tenantId, (tx) => tx.select({ balance: suppliers.balance }).from(suppliers).where(eq(suppliers.id, supplierId)));
    expect(Number(s!.balance)).toBeCloseTo(-2469.12, 2);
    // Spawned count across all runs adds up to exactly the 2 periods.
    const spawned = results.reduce((t, r) => t + (r.status === "fulfilled" ? r.value.spawned : 0), 0);
    expect(spawned).toBe(2);
  });
});
