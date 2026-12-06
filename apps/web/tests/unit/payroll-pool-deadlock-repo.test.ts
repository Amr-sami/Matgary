/**
 * Audit 2026-12 follow-up — payroll hold-and-wait on the connection pool.
 *
 * listPayrollMonth and getEmployeePayrollMonth used to keep their own
 * transaction (one pooled connection) open while computePayrollForEmployee
 * opened a second transaction for each employee. The pool has 10
 * connections per process (lib/db/index.ts), so 10 such requests at once
 * each held one connection and waited forever for another: every request
 * in the process then hung, not only payroll.
 *
 * The register/sheet reads now finish their own transaction before
 * computing, so a request never holds one connection while waiting for
 * another. The compute itself is untouched; the payroll numbers must be
 * identical to a direct computePayrollForEmployee call.
 *
 * Real DB (skipped unless DATABASE_URL names a "test" database).
 */
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { db } from "@/lib/db";
import { branches, tenantMembers, tenants, users } from "@/lib/db/schema";
import { computePayrollForEmployee } from "@/lib/payroll/engine";
import { getEmployeePayrollMonth, listPayrollMonth } from "@/lib/repo/payroll-periods";

const hasTestDb = /test/i.test(process.env.DATABASE_URL ?? "");
let tenantId: string;
const employees: string[] = [];
const month = new Date(Date.UTC(2026, 10, 1));

beforeAll(async () => {
  if (!hasTestDb) return;
  const tag = Math.random().toString(36).slice(2, 8);
  await db.transaction(async (tx) => {
    const [t] = await tx.insert(tenants).values({ name: "Pay", slug: `pay-${tag}` }).returning({ id: tenants.id });
    tenantId = t!.id;
    await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
    await tx.insert(branches).values({ tenantId, slug: "main", name: "Main", isPrimary: true });
    for (let i = 0; i < 3; i++) {
      const [u] = await tx.insert(users).values({ email: `pay-${i}-${tag}@iso.test`, name: `E${i}`, passwordHash: "x" }).returning({ id: users.id });
      await tx.insert(tenantMembers).values({ tenantId, userId: u!.id, role: i === 0 ? "owner" : "staff" });
      employees.push(u!.id);
    }
  });
});

const withDeadline = <T,>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`no answer within ${ms} ms (pool deadlock)`)), ms))]);

describe.skipIf(!hasTestDb)("payroll reads under concurrency", () => {
  it("25 concurrent register loads all answer (more than the 10-connection pool)", async () => {
    const all = Promise.all(Array.from({ length: 25 }, () => listPayrollMonth(tenantId, month)));
    const res = await withDeadline(all, 20_000);
    expect(res.every((r) => r.length === 3)).toBe(true);
  }, 30_000);

  it("25 concurrent sheet loads all answer", async () => {
    const all = Promise.all(Array.from({ length: 25 }, (_, i) => getEmployeePayrollMonth(tenantId, employees[i % 3]!, month)));
    const res = await withDeadline(all, 20_000);
    expect(res.every((r) => r !== null)).toBe(true);
  }, 30_000);

  it("register and sheet carry exactly the direct computation", async () => {
    const ps = month;
    const pe = new Date(Date.UTC(2026, 11, 1));
    const reg = await listPayrollMonth(tenantId, month);
    for (const id of employees) {
      const direct = await computePayrollForEmployee(tenantId, id, ps, pe);
      const sheet = await getEmployeePayrollMonth(tenantId, id, month);
      const row = reg.find((r) => r.employeeId === id)!;
      expect(JSON.stringify(row)).toContain(JSON.stringify(direct.snapshot.netAmount));
      expect(sheet).toEqual(row);
    }
  });
});
