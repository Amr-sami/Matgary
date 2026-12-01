// Inbox paging — keyset cursor on listNotificationsForUser (GET
// /api/notifications?cursor=). Real Postgres; rows sharing one created_at
// prove the (created_at, id) keyset never skips or repeats a row.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/lib/db";
import { notifications } from "@/lib/db/schema";
import { listNotificationsForUser } from "@/lib/repo/notifications";
import { seedPayrollTenant, type PayrollTenantSeed } from "./payroll-fixtures";

let A: PayrollTenantSeed;

beforeAll(async () => {
  A = await seedPayrollTenant("inbox-paging");
  const base = Date.now();
  await withTenant(A.tenantId, async (tx) => {
    const rows = Array.from({ length: 7 }, (_, i) => ({
      tenantId: A.tenantId,
      branchId: null,
      userId: A.ownerId,
      kind: "info",
      title: `n${i}`,
      // Three rows share one timestamp to exercise the id tiebreak.
      createdAt: new Date(i < 3 ? base : base - i * 1000),
    }));
    await tx.insert(notifications).values(rows);
  });
});

afterAll(async () => {
  await A.cleanup();
});

describe("listNotificationsForUser keyset paging", () => {
  it("walks every row exactly once in newest-first order", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 10; guard++) {
      const page = await listNotificationsForUser(A.tenantId, A.ownerId, 2, cursor);
      seen.push(...page.map((n) => n.id));
      if (page.length < 2) break;
      cursor = page[page.length - 1].id;
    }
    const all = await listNotificationsForUser(A.tenantId, A.ownerId, 50);
    expect(all).toHaveLength(7);
    expect(seen).toEqual(all.map((n) => n.id));
  });

  it("returns nothing for an unknown cursor", async () => {
    const page = await listNotificationsForUser(
      A.tenantId,
      A.ownerId,
      10,
      "00000000-0000-4000-8000-000000000000",
    );
    expect(page).toHaveLength(0);
  });
});
