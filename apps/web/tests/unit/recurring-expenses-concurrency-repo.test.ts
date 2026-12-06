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

// Review of 5521ed1 (audit 2026-12 follow-up): the catch-up locks the template
// and then the supplier; deleteExpense used to update the supplier first and
// delete the template second — the opposite order, so the two could deadlock.
// And two concurrent deletes of the same expense both credited the supplier.
describe.skipIf(!hasTestDb)("deleteExpense under concurrency", () => {
  it("concurrent deletes of one supplier expense credit the supplier exactly once", async () => {
    const { deleteExpense } = await import("@/lib/repo/expenses");
    for (let round = 0; round < 5; round++) {
      const { id: supplierId } = await addSupplier(tenantId, branchId, { name: `Del ${Math.random().toString(36).slice(2, 6)}` });
      const [row] = await withTenant(tenantId, (tx) =>
        tx.insert(expenses).values({ tenantId, branchId, title: "Once", amount: "100.25", category: "rent", date: new Date(), supplierId }).returning({ id: expenses.id }),
      );
      const results = await Promise.allSettled(Array.from({ length: 8 }, () => deleteExpense(tenantId, row!.id)));
      expect(results.filter((r) => r.status === "rejected")).toHaveLength(0);
      expect(results.filter((r) => r.status === "fulfilled" && r.value === true)).toHaveLength(1);
      const [s] = await withTenant(tenantId, (tx) => tx.select({ balance: suppliers.balance }).from(suppliers).where(eq(suppliers.id, supplierId)));
      expect(Number(s!.balance)).toBeCloseTo(100.25, 2);
    }
  });

  it("deleting a due template while catch-ups run never deadlocks or fails, and the money adds up", async () => {
    const { deleteExpense } = await import("@/lib/repo/expenses");
    for (let round = 0; round < 10; round++) {
      const { id: supplierId } = await addSupplier(tenantId, branchId, { name: `DL ${Math.random().toString(36).slice(2, 6)}` });
      const tplId = await template(supplierId, 1);
      const ops = [
        ...Array.from({ length: 6 }, () => materializeDueRecurringExpenses(tenantId)),
        deleteExpense(tenantId, tplId),
        ...Array.from({ length: 6 }, () => materializeDueRecurringExpenses(tenantId)),
      ];
      const results = await Promise.allSettled(ops);
      const failed = results.filter((r) => r.status === "rejected").map((r) => { const e = (r as PromiseRejectedResult).reason as { cause?: { message?: string; code?: string } }; return `${e?.cause?.code ?? ""} ${e?.cause?.message ?? String(e)}`.slice(0, 120); });
      expect(failed).toEqual([]);
      // Either the catch-up ran first (one child, supplier −1234.56, then the
      // template's own delete credits its amount back: −1234.56 + 1234.56 = 0
      // for the template row... the template itself never debited) or the
      // delete ran first (no child). Supplier = −1234.56 × children − 0.
      const children = await withTenant(tenantId, (tx) =>
        tx.select({ id: expenses.id }).from(expenses).where(and(eq(expenses.tenantId, tenantId), eq(expenses.parentExpenseId, tplId))),
      );
      expect(children.length).toBeLessThanOrEqual(1);
      const [s] = await withTenant(tenantId, (tx) => tx.select({ balance: suppliers.balance }).from(suppliers).where(eq(suppliers.id, supplierId)));
      expect(Number(s!.balance)).toBeCloseTo(-1234.56 * children.length + 1234.56, 2);
    }
  });
});

describe.skipIf(!hasTestDb)("recurring catch-up: dates and tenant isolation (review of 5521ed1)", () => {
  it("monthly and weekly catch-ups produce the same dates as the unlocked code's rule", async () => {
    for (const period of ["monthly", "weekly"] as const) {
      const due = new Date();
      if (period === "monthly") due.setMonth(due.getMonth() - 3);
      else due.setDate(due.getDate() - 20);
      const [row] = await withTenant(tenantId, (tx) =>
        tx.insert(expenses).values({ tenantId, branchId, title: `D-${period}`, amount: "10", category: "rent", date: due, isRecurring: true, recurrencePeriod: period, nextOccurrenceDate: due }).returning({ id: expenses.id }),
      );
      await Promise.all(Array.from({ length: 6 }, () => materializeDueRecurringExpenses(tenantId)));
      // The rule, re-derived: from `due`, step one period while <= now, max 12.
      const want: number[] = [];
      let o = new Date(due);
      for (let i = 0; i < 12 && o <= new Date(); i++) {
        want.push(o.getTime());
        o = new Date(o);
        if (period === "weekly") o.setDate(o.getDate() + 7); else o.setMonth(o.getMonth() + 1);
      }
      const got = await withTenant(tenantId, (tx) =>
        tx.select({ date: expenses.date }).from(expenses).where(and(eq(expenses.tenantId, tenantId), eq(expenses.parentExpenseId, row!.id))),
      );
      expect(got.map((g) => g.date.getTime()).sort((a, b) => a - b)).toEqual(want);
      const [tpl] = await withTenant(tenantId, (tx) => tx.select({ next: expenses.nextOccurrenceDate }).from(expenses).where(eq(expenses.id, row!.id)));
      expect(tpl!.next!.getTime()).toBe(o.getTime());
    }
  });

  it("one tenant's catch-ups never touch another tenant's due template", async () => {
    const tag = Math.random().toString(36).slice(2, 8);
    const other = await db.transaction(async (tx) => {
      const [t] = await tx.insert(tenants).values({ name: "Other", slug: `recur-o-${tag}` }).returning({ id: tenants.id });
      await tx.execute(sql`select set_config('app.tenant_id', ${t!.id}, true)`);
      const [b] = await tx.insert(branches).values({ tenantId: t!.id, slug: "main", name: "Main", isPrimary: true }).returning({ id: branches.id });
      const due = new Date(Date.now() - 86_400_000);
      const [e] = await tx.insert(expenses).values({ tenantId: t!.id, branchId: b!.id, title: "Other rent", amount: "50", category: "rent", date: due, isRecurring: true, recurrencePeriod: "monthly", nextOccurrenceDate: due }).returning({ id: expenses.id });
      return { tenantId: t!.id, tplId: e!.id, due };
    });
    await Promise.all(Array.from({ length: 10 }, () => materializeDueRecurringExpenses(tenantId)));
    const kids = await withTenant(other.tenantId, (tx) => tx.select({ id: expenses.id }).from(expenses).where(eq(expenses.parentExpenseId, other.tplId)));
    expect(kids).toHaveLength(0);
    const [tpl] = await withTenant(other.tenantId, (tx) => tx.select({ next: expenses.nextOccurrenceDate }).from(expenses).where(eq(expenses.id, other.tplId)));
    expect(tpl!.next!.getTime()).toBe(other.due.getTime());
  });
});
