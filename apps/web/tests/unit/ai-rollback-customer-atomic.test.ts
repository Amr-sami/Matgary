/**
 * Second review L-C3: the AI rollback of `customer.create` used to check the
 * wallet (dependency.ts) and delete it in separate transactions, so points or
 * credit granted in between were deleted with the wallet. The dependency
 * check is stubbed here to "passed" — exactly the state the race leaves the
 * executor in — and the delete itself must still refuse a funded wallet or
 * one with history, while an untouched wallet is removed as before.
 *
 * Needs DATABASE_URL to name a "test" database (skipped otherwise).
 */
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

const hasTestDb = /test/i.test(process.env.DATABASE_URL ?? "");

vi.mock("@/lib/ai/operations/dependency", () => ({
  checkDependencies: vi.fn(async () => null),
  isDestructiveRollback: vi.fn(() => true),
}));
vi.mock("@/lib/repo/activity", () => ({ logActivity: vi.fn(), insertActivityRow: vi.fn() }));

import { db, withTenant } from "@/lib/db";
import { branches, tenants, users } from "@/lib/db/schema";
import { executeRollback } from "@/lib/ai/operations/rollback";

let tenantId: string;
let branchId: string;
let userId: string;
const tag = () => Math.random().toString(36).slice(2, 8);

beforeAll(async () => {
  if (!hasTestDb) return;
  const made = await db.transaction(async (tx) => {
    const [t] = await tx.insert(tenants).values({ name: "RbCust", slug: `rbcust-${tag()}` }).returning({ id: tenants.id });
    await tx.execute(sql`select set_config('app.tenant_id', ${t.id}, true)`);
    const [b] = await tx
      .insert(branches)
      .values({ tenantId: t.id, slug: "main", name: "Main", isPrimary: true })
      .returning({ id: branches.id });
    const [u] = await tx
      .insert(users)
      .values({ email: `rbcust-${tag()}@iso.test`, name: "o", passwordHash: "x" })
      .returning({ id: users.id });
    return { t: t.id, b: b.id, u: u.id };
  });
  tenantId = made.t;
  branchId = made.b;
  userId = made.u;
});

async function wallet(phone: string, points: number, credit: number) {
  await withTenant(tenantId, (tx) =>
    tx.execute(sql`INSERT INTO customer_wallets (tenant_id, branch_id, customer_phone, points, credit)
                   VALUES (${tenantId}, ${branchId}, ${phone}, ${points}, ${credit})`),
  );
}
async function exists(phone: string) {
  const rows = (await withTenant(tenantId, (tx) =>
    tx.execute(sql`SELECT 1 FROM customer_wallets WHERE tenant_id = ${tenantId} AND customer_phone = ${phone}`),
  )) as unknown as unknown[];
  return rows.length > 0;
}
function op(phone: string) {
  return {
    id: "00000000-0000-4000-8000-000000000000",
    tenantId,
    userId,
    branchId,
    conversationId: null,
    operationType: "customer.create",
    entityType: "customer",
    entityId: null,
    entityLabel: phone,
    entityKey: { branchId, phone },
    beforeState: { exists: false },
    afterState: {},
    affectedFields: [],
    reversible: true,
    status: "recorded",
    expiresAt: new Date(Date.now() + 60_000),
    rollbackOperationId: null,
  } as never;
}

describe.skipIf(!hasTestDb)("L-C3 customer.create rollback is atomic", () => {
  it("a wallet funded after the check is kept (points or credit)", async () => {
    for (const [pts, cr] of [[10, 0], [0, 25]] as const) {
      const phone = `+2010${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}`;
      await wallet(phone, pts, cr);
      const r = await executeRollback({ op: op(phone), actorUserId: userId, actorName: null, conversationId: null });
      expect(r.ok).toBe(false);
      expect(await exists(phone)).toBe(true);
    }
  });

  it("an empty wallet with wallet history is kept", async () => {
    const phone = `+2011${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}`;
    await wallet(phone, 0, 0);
    await withTenant(tenantId, (tx) =>
      tx.execute(sql`INSERT INTO customer_wallet_events (tenant_id, branch_id, customer_phone, kind, points_delta)
                     VALUES (${tenantId}, ${branchId}, ${phone}, 'points_earn', 5)`),
    );
    const r = await executeRollback({ op: op(phone), actorUserId: userId, actorName: null, conversationId: null });
    expect(r.ok).toBe(false);
    expect(await exists(phone)).toBe(true);
  });

  it("an untouched empty wallet is still removed", async () => {
    const phone = `+2012${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}`;
    await wallet(phone, 0, 0);
    // Only the restore half runs here: the op is synthetic (no ai_operations
    // row), so recording the rollback afterwards fails — the wallet delete
    // is what is under test.
    await executeRollback({ op: op(phone), actorUserId: userId, actorName: null, conversationId: null }).catch(() => undefined);
    expect(await exists(phone)).toBe(false);
  });
});
