/**
 * Audit 2026-12 — customer settlement race. settleCustomerPayment read the
 * unpaid lines without a lock and wrote amount_paid as an absolute value,
 * so two payments recorded at the same moment could both read the old
 * amount: every sale_payments row survived but amount_paid moved once, and
 * a debt could be over-credited.
 *
 * Runs against the real repo and a live test DB (same harness as
 * oversell-repo.test.ts). Needs DATABASE_URL to name a "test" database
 * (skipped otherwise). Creates its own tenant and never truncates.
 */
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import { db, withTenant } from "@/lib/db";
import {
  branches,
  categories,
  shopSettings,
  tenantMembers,
  tenants,
  users,
} from "@/lib/db/schema";
import { addProduct } from "@/lib/repo/catalog";
import { recordCartSale, settleCustomerPayment } from "@/lib/repo/operations";
import { seedCornerStorePreset } from "@/lib/seeds/cornerstore";
import { OWNER_SALE_AUTHORITY } from "./helpers/sale-authority";

const url = process.env.DATABASE_URL ?? "";
const hasTestDb = /test/i.test(url);

let tenantId: string;
let branchId: string;
let userId: string;
let categoryId: string;

async function freshProduct(quantity: number): Promise<string> {
  const { id } = await addProduct(tenantId, branchId, {
    name: `Settlement ${quantity}-${Math.random().toString(36).slice(2, 6)}`,
    categoryId,
    quantity,
    price: 10,
    lowStockThreshold: 0,
  });
  return id;
}

const tag = () => Math.random().toString(36).slice(2, 8);

beforeAll(async () => {
  if (!hasTestDb) return;
  const made = await db.transaction(async (tx) => {
    const [u] = await tx
      .insert(users)
      .values({ email: `settlement-${Date.now()}@iso.test`, name: "Concurrency", passwordHash: "x" })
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


describe.skipIf(!hasTestDb)("customer settlement under concurrency", () => {
  async function owedState(phone: string) {
    return withTenant(tenantId, async (tx) => {
      const rows = (await tx.execute(sql`
        SELECT COALESCE(SUM(amount_paid), 0)::text AS paid,
               COALESCE(SUM(CAST(total_price AS numeric(14,2)) - amount_paid) FILTER (WHERE NOT is_paid AND NOT is_returned), 0)::text AS owed,
               (SELECT COALESCE(SUM(sp.amount), 0)::text FROM sale_payments sp
                  JOIN sales s2 ON s2.id = sp.sale_id
                 WHERE s2.tenant_id = ${tenantId} AND s2.customer_phone = ${phone}) AS ledger
          FROM sales WHERE tenant_id = ${tenantId} AND customer_phone = ${phone}
      `)) as unknown as Array<{ paid: string; owed: string; ledger: string }>;
      return { paid: Number(rows[0]!.paid), owed: Number(rows[0]!.owed), ledger: Number(rows[0]!.ledger) };
    });
  }

  it("10 concurrent payments of 50 on a 1,000 debt: amount_paid, ledger and balance all agree", async () => {
    const productId = await freshProduct(100);
    const phone = `+2010${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
    await recordCartSale(
      tenantId,
      [{ productId, quantity: 2, pricePerUnit: 500 }],
      {
        branchId, recordedByUserId: userId, authority: OWNER_SALE_AUTHORITY, recordedByRole: "owner",
        paymentMethod: "deferred", amountPaidNow: 0, customerName: "Concurrency", customerPhone: phone,
        invoiceId: `INV-CNC-S-${tag()}`,
      },
    );
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () =>
        settleCustomerPayment(tenantId, { customerPhone: phone, amount: 50, method: "cash", recordedByUserId: userId, branchId }),
      ),
    );
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(0);
    const s = await owedState(phone);
    expect(s.ledger).toBe(500); // ten payment rows of 50
    expect(s.paid).toBe(500); // the sale lines reflect all ten
    expect(s.owed).toBe(500); // 1,000 − 500
  });

  it("concurrent payments larger than the debt never over-credit", async () => {
    const productId = await freshProduct(100);
    const phone = `+2011${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
    await recordCartSale(
      tenantId,
      [{ productId, quantity: 1, pricePerUnit: 300 }],
      {
        branchId, recordedByUserId: userId, authority: OWNER_SALE_AUTHORITY, recordedByRole: "owner",
        paymentMethod: "deferred", amountPaidNow: 0, customerName: "Concurrency", customerPhone: phone,
        invoiceId: `INV-CNC-T-${tag()}`,
      },
    );
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        settleCustomerPayment(tenantId, { customerPhone: phone, amount: 200, method: "cash", recordedByUserId: userId, branchId }),
      ),
    );
    const applied = results
      .filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof settleCustomerPayment>>> => r.status === "fulfilled")
      .reduce((sum, r) => sum + r.value.appliedAmount, 0);
    const s = await owedState(phone);
    expect(applied).toBe(300);
    expect(s.ledger).toBe(300);
    expect(s.paid).toBe(300);
    expect(s.owed).toBe(0);
  });
});

