/**
 * SEC-06 / SEC-12 / SEC-25 regression suite (security remediation, pos).
 *
 * The real routes and the real repo against the live test DB. Only the
 * session (auth-helpers), the per-tenant rate limit, the activity log and the
 * Redis idempotency store are faked — the session fake applies the real
 * `can()` so each role sees exactly the permission checks production does.
 *
 * Roles: owner · admin-level staff (LEVEL_PERMISSIONS.admin, which excludes
 * the owner-granted exceptions) · supervisor · cashier · custom (cashier +
 * an explicit override_price / backdate_sales / oversell grant).
 *
 * Needs DATABASE_URL to name a "test" database (skipped otherwise). Creates
 * its own tenant and never truncates.
 */
import { NextRequest } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { LEVEL_PERMISSIONS, can, type Permission } from "@/lib/permissions";

const url = process.env.DATABASE_URL ?? "";
const hasTestDb = /test/i.test(url);

// ─── session fake (real can()) ───────────────────────────────────────────────

const session = vi.hoisted(() => ({
  ctx: null as null | {
    userId: string;
    tenantId: string;
    role: string;
    permissions: string[];
    branchId: string;
    branchName: string;
    isPrimaryBranch: boolean;
    allowedBranchIds: string[];
  },
}));

vi.mock("@/lib/api/auth-helpers", async () => {
  const { NextResponse } = await import("next/server");
  const perms = await import("@/lib/permissions");
  const gate = async (perm: Permission) => {
    const ctx = session.ctx!;
    if (perms.can(ctx as never, perm)) return { ok: true as const, ctx };
    return { ok: false as const, response: NextResponse.json({ error: "Forbidden" }, { status: 403 }) };
  };
  return {
    requirePermissionWithBranch: vi.fn(gate),
    requirePermissionWithBranchEnforced: vi.fn(gate),
    requirePermissionAudited: vi.fn(gate),
    requireTenantWithBranch: vi.fn(async () => ({ ok: true, ctx: session.ctx })),
    requireTenant: vi.fn(async () => ({ ok: true, ctx: session.ctx })),
  };
});
vi.mock("@/lib/api/tenant-rate-limit", () => ({
  checkTenantRateLimit: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/repo/activity", () => ({ logActivity: vi.fn() }));
const idempStore = vi.hoisted(() => new Map<string, { status: number; body: unknown; at: number; fingerprint?: string }>());
vi.mock("@/lib/api/idempotency", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/idempotency")>("@/lib/api/idempotency");
  return {
    ...actual,
    lookupIdempotent: vi.fn(async (tenantId: string, key: string, fingerprint: string) =>
      actual.classifyLookup(idempStore.get(`${tenantId}:${key}`) ?? null, fingerprint),
    ),
    rememberResponse: vi.fn(async (tenantId: string, key: string, status: number, body: unknown, fingerprint?: string) => {
      idempStore.set(`${tenantId}:${key}`, { status, body, at: Date.now(), ...(fingerprint ? { fingerprint } : {}) });
    }),
  };
});

import { db, withTenant } from "@/lib/db";
import { getAdminDb } from "@/lib/admin/db";
import {
  branches,
  categories,
  customerWalletEvents,
  customerWallets,
  products,
  sales,
  shopSettings,
  tenantMembers,
  tenants,
  users,
} from "@/lib/db/schema";
import { isDomainError } from "@/lib/errors";
import { addProduct } from "@/lib/repo/catalog";
import { recordCartSale, recordReturn, recordReturns, recordSale } from "@/lib/repo/operations";
import { seedCornerStorePreset } from "@/lib/seeds/cornerstore";
import { BACKDATE_WINDOW_MS, NO_SALE_AUTHORITY, saleAuthorityFor } from "@/lib/sales/exceptions";
import { POST as cartPOST } from "@/app/api/sales/cart/route";
import { POST as legacyPOST } from "@/app/api/sales/route";
import { PATCH as salePATCH } from "@/app/api/sales/[id]/route";
import { POST as returnPOST } from "@/app/api/returns/route";
import { POST as returnBatchPOST } from "@/app/api/returns/batch/route";

// ─── fixture ─────────────────────────────────────────────────────────────────

type RoleName = "owner" | "admin" | "supervisor" | "cashier" | "custom";
const ROLE_PERMS: Record<RoleName, { role: string; permissions: Permission[] }> = {
  owner: { role: "owner", permissions: [] },
  admin: { role: "staff", permissions: LEVEL_PERMISSIONS.admin },
  supervisor: { role: "staff", permissions: LEVEL_PERMISSIONS.supervisor },
  cashier: { role: "staff", permissions: LEVEL_PERMISSIONS.cashier },
  // Cashier plus all three owner-granted exceptions, granted one by one.
  custom: {
    role: "staff",
    permissions: [...LEVEL_PERMISSIONS.cashier, "modify_sales", "override_price", "backdate_sales", "oversell"],
  },
};
const ROLES = Object.keys(ROLE_PERMS) as RoleName[];
/** Who may use the exceptions: the owner implicitly, custom by grant. */
const MAY_EXCEPT: Record<RoleName, boolean> = {
  owner: true,
  admin: false,
  supervisor: false,
  cashier: false,
  custom: true,
};

let tenantId: string;
let branchId: string;
let categoryId: string;
const userIds = {} as Record<RoleName, string>;
const tag = () => Math.random().toString(36).slice(2, 8);

function as(role: RoleName) {
  session.ctx = {
    userId: userIds[role],
    tenantId,
    role: ROLE_PERMS[role].role,
    permissions: ROLE_PERMS[role].permissions,
    branchId,
    branchName: "Main",
    isPrimaryBranch: true,
    allowedBranchIds: [branchId],
  };
}

async function freshProduct(quantity: number, price = 100): Promise<string> {
  const { id } = await addProduct(tenantId, branchId, {
    name: `SecPos ${tag()}`,
    categoryId,
    quantity,
    price,
    lowStockThreshold: 0,
  });
  return id;
}

async function stockOf(productId: string): Promise<number> {
  const rows = await withTenant(tenantId, (tx) =>
    tx.select({ q: products.quantity }).from(products).where(and(eq(products.tenantId, tenantId), eq(products.id, productId))),
  );
  return rows[0]!.q;
}

async function exceptionsFor(invoiceId: string) {
  return withTenant(tenantId, async (tx) =>
    (await tx.execute(sql`
      SELECT kind, source, actor_user_id, product_id, original_value, overridden_value, reason
        FROM sale_exceptions WHERE tenant_id = ${tenantId} AND invoice_id = ${invoiceId}
       ORDER BY kind`)) as unknown as Array<{
      kind: string;
      source: string;
      actor_user_id: string | null;
      product_id: string | null;
      original_value: string;
      overridden_value: string;
      reason: string | null;
    }>,
  );
}

function req(path: string, body: unknown, method = "POST", headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function cart(body: unknown, key: string | null = `K${tag()}${tag()}`) {
  const res = await cartPOST(req("/api/sales/cart", body, "POST", key ? { "Idempotency-Key": key } : {}));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

beforeAll(async () => {
  if (!hasTestDb) return;
  const made = await db.transaction(async (tx) => {
    const [t] = await tx
      .insert(tenants)
      .values({ name: "SecPos", slug: `secpos-${tag()}` })
      .returning({ id: tenants.id });
    await tx.execute(sql`select set_config('app.tenant_id', ${t.id}, true)`);
    const [b] = await tx
      .insert(branches)
      .values({ tenantId: t.id, slug: "main", name: "الفرع الرئيسي", isPrimary: true })
      .returning({ id: branches.id });
    const ids = {} as Record<RoleName, string>;
    for (const role of ROLES) {
      const [u] = await tx
        .insert(users)
        .values({ email: `secpos-${role}-${tag()}@iso.test`, name: role, passwordHash: "x" })
        .returning({ id: users.id });
      ids[role] = u.id;
      await tx.insert(tenantMembers).values({
        tenantId: t.id,
        userId: u.id,
        role: ROLE_PERMS[role].role,
        permissions: ROLE_PERMS[role].permissions,
      });
    }
    await tx.insert(shopSettings).values({ tenantId: t.id, branchId: b.id, shopName: "SecPos", loyaltyEnabled: true });
    await seedCornerStorePreset(tx, t.id, b.id);
    return { tenantId: t.id, branchId: b.id, ids };
  });
  tenantId = made.tenantId;
  branchId = made.branchId;
  Object.assign(userIds, made.ids);
  const cats = await withTenant(tenantId, (tx) =>
    tx.select({ id: categories.id }).from(categories).where(eq(categories.tenantId, tenantId)).limit(1),
  );
  categoryId = cats[0]!.id;
});

beforeEach(() => idempStore.clear());

// ─── SEC-06: the cart route, every role ─────────────────────────────────────

describe.skipIf(!hasTestDb)("SEC-06 POST /api/sales/cart — price, date, oversell by role", () => {
  for (const role of ROLES) {
    describe(role, () => {
      it("ordinary sale: list price + line discount + order discount books; staff discounts are audited (M-1)", async () => {
        as(role);
        const p = await freshProduct(10, 100);
        const inv = `INV-OK-${tag()}`;
        const r = await cart({
          lines: [{ productId: p, quantity: 2, pricePerUnit: 100, lineDiscountType: "percentage", lineDiscountValue: 10 }],
          options: { invoiceId: inv, paymentMethod: "cash", orderDiscountType: "fixed", orderDiscountValue: 5 },
        });
        expect(r.status).toBe(201);
        // 200 − 20 (10 %) − 5 = 175 — the discount math is unchanged.
        expect(r.body.total).toBe(175);
        expect(await stockOf(p)).toBe(8);
        // Second review M-1: never capped, but a non-owner's discounts are
        // recorded (before / after / percentage). The owner's are not.
        const ex = await exceptionsFor(inv);
        if (role === "owner") {
          expect(ex).toHaveLength(0);
        } else {
          expect(ex.map((e) => [e.kind, e.product_id, e.original_value, e.overridden_value])).toEqual(
            expect.arrayContaining([
              ["discount", p, "200.00", "180.00"],
              ["discount", null, "180.00", "175.00"],
            ]),
          );
          expect(ex).toHaveLength(2);
          expect(ex.every((e) => e.actor_user_id === userIds[role] && e.source === "cart")).toBe(true);
        }
      });

      it("live sale carrying customDate = now (mobile) and 48 h back books without backdate_sales", async () => {
        as(role);
        const p = await freshProduct(10);
        const now = await cart({
          lines: [{ productId: p, quantity: 1, pricePerUnit: 100 }],
          options: { paymentMethod: "cash", customDate: new Date().toISOString() },
        });
        expect(now.status).toBe(201);
        const inv = `INV-48-${tag()}`;
        const late = await cart({
          lines: [{ productId: p, quantity: 1, pricePerUnit: 100 }],
          options: { invoiceId: inv, paymentMethod: "cash", customDate: new Date(Date.now() - 48 * 3600_000).toISOString() },
        });
        expect(late.status).toBe(201);
        expect(await exceptionsFor(inv)).toHaveLength(0);
      });

      it("price 0.01 on a 100.00 product", async () => {
        as(role);
        const p = await freshProduct(10, 100);
        const inv = `INV-PR-${tag()}`;
        const r = await cart({
          lines: [{ productId: p, quantity: 1, pricePerUnit: 0.01 }],
          options: { invoiceId: inv, paymentMethod: "cash", overrideReason: "damaged box" },
        });
        if (MAY_EXCEPT[role]) {
          expect(r.status).toBe(201);
          const ex = await exceptionsFor(inv);
          expect(ex).toEqual([
            {
              kind: "price_override",
              source: "cart",
              actor_user_id: userIds[role],
              product_id: p,
              original_value: "100.00",
              overridden_value: "0.01",
              reason: "damaged box",
            },
          ]);
        } else {
          expect(r.status).toBe(403);
          expect(r.body.error).toBe("PRICE_OVERRIDE_FORBIDDEN");
          expect(await stockOf(p)).toBe(10); // nothing booked
        }
      });

      it("a price ABOVE list is an override too", async () => {
        as(role);
        const p = await freshProduct(10, 100);
        const r = await cart({ lines: [{ productId: p, quantity: 1, pricePerUnit: 150 }], options: { paymentMethod: "cash" } });
        expect(r.status).toBe(MAY_EXCEPT[role] ? 201 : 403);
      });

      it("backdated to 2024-01-01", async () => {
        as(role);
        const p = await freshProduct(10);
        const inv = `INV-BD-${tag()}`;
        const r = await cart({
          lines: [{ productId: p, quantity: 1, pricePerUnit: 100 }],
          options: { invoiceId: inv, paymentMethod: "cash", customDate: "2024-01-01T10:00:00.000Z" },
        });
        if (MAY_EXCEPT[role]) {
          expect(r.status).toBe(201);
          const ex = await exceptionsFor(inv);
          expect(ex).toHaveLength(1);
          expect(ex[0]).toMatchObject({ kind: "backdate", overridden_value: "2024-01-01T10:00:00.000Z", actor_user_id: userIds[role] });
        } else {
          expect(r.status).toBe(403);
          expect(r.body.error).toBe("BACKDATE_FORBIDDEN");
          expect(await stockOf(p)).toBe(10);
        }
      });

      it("a future date (+2 days) is refused for everyone", async () => {
        as(role);
        const p = await freshProduct(10);
        const r = await cart({
          lines: [{ productId: p, quantity: 1, pricePerUnit: 100 }],
          options: { paymentMethod: "cash", customDate: new Date(Date.now() + 2 * 86400_000).toISOString() },
        });
        expect(r.status).toBe(400);
        expect(r.body.error).toBe("SALE_DATE_IN_FUTURE");
      });

      it("oversell 10,000 vs 50 with allowOversell + a client Idempotency-Key", async () => {
        as(role);
        const p = await freshProduct(50, 250);
        const inv = `INV-OV-${tag()}`;
        const r = await cart({
          lines: [{ productId: p, quantity: 10_000, pricePerUnit: 250 }],
          options: { invoiceId: inv, paymentMethod: "cash", allowOversell: true },
        });
        if (MAY_EXCEPT[role]) {
          expect(r.status).toBe(201);
          expect(await stockOf(p)).toBe(0);
          const ex = await exceptionsFor(inv);
          expect(ex).toEqual([
            expect.objectContaining({ kind: "oversell", product_id: p, original_value: "50", overridden_value: "10000" }),
          ]);
        } else {
          expect(r.status).toBe(403);
          expect(r.body.error).toBe("OVERSELL_FORBIDDEN");
          expect(await stockOf(p)).toBe(50);
        }
      });

      it("allowOversell with enough stock is harmless (no exception used)", async () => {
        as(role);
        const p = await freshProduct(5);
        const inv = `INV-OVOK-${tag()}`;
        const r = await cart({
          lines: [{ productId: p, quantity: 2, pricePerUnit: 100 }],
          options: { invoiceId: inv, paymentMethod: "cash", allowOversell: true },
        });
        expect(r.status).toBe(201);
        expect(await exceptionsFor(inv)).toHaveLength(0);
      });

      it("X-Outbox-Replay does not grant anything", async () => {
        as(role);
        const p = await freshProduct(1);
        const res = await cartPOST(
          req(
            "/api/sales/cart",
            { lines: [{ productId: p, quantity: 3, pricePerUnit: 1 }], options: { paymentMethod: "cash", allowOversell: true, customDate: "2024-01-01T00:00:00.000Z" } },
            "POST",
            { "Idempotency-Key": `K${tag()}${tag()}`, "X-Outbox-Replay": "1" },
          ),
        );
        expect(res.status).toBe(MAY_EXCEPT[role] ? 201 : 403);
      });
    });
  }

  it("without an Idempotency-Key the oversell flag is still refused (400) even for the owner", async () => {
    as("owner");
    const p = await freshProduct(1);
    const r = await cart({ lines: [{ productId: p, quantity: 3, pricePerUnit: 100 }], options: { allowOversell: true } }, null);
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("OVERSELL_REQUIRES_IDEMPOTENCY_KEY");
  });

  it("custom grant of override_price ONLY: price ok, backdate and oversell refused", async () => {
    session.ctx = {
      userId: userIds.custom,
      tenantId,
      role: "staff",
      permissions: [...LEVEL_PERMISSIONS.cashier, "override_price"],
      branchId,
      branchName: "Main",
      isPrimaryBranch: true,
      allowedBranchIds: [branchId],
    };
    const p = await freshProduct(1);
    expect((await cart({ lines: [{ productId: p, quantity: 1, pricePerUnit: 80 }], options: {} })).status).toBe(201);
    const p2 = await freshProduct(1);
    expect((await cart({ lines: [{ productId: p2, quantity: 1, pricePerUnit: 100 }], options: { customDate: "2024-06-01T00:00:00.000Z" } })).body.error).toBe("BACKDATE_FORBIDDEN");
    expect((await cart({ lines: [{ productId: p2, quantity: 5, pricePerUnit: 100 }], options: { allowOversell: true } })).body.error).toBe("OVERSELL_FORBIDDEN");
  });
});

// ─── SEC-06: the legacy single-line route and the repo default ──────────────

describe.skipIf(!hasTestDb)("SEC-06 legacy POST /api/sales + repo fail-closed default", () => {
  it("cashier: non-list price 403, list price 201; owner override is audited", async () => {
    const p = await freshProduct(10, 40);
    as("cashier");
    const bad = await legacyPOST(req("/api/sales", { productId: p, quantitySold: 1, pricePerUnit: 1 }));
    expect(bad.status).toBe(403);
    expect(((await bad.json()) as { error: string }).error).toBe("PRICE_OVERRIDE_FORBIDDEN");
    const ok = await legacyPOST(req("/api/sales", { productId: p, quantitySold: 1, pricePerUnit: 40 }));
    expect(ok.status).toBe(201);
    as("cashier");
    const old = await legacyPOST(req("/api/sales", { productId: p, quantitySold: 1, pricePerUnit: 40, customDate: "2024-01-01T00:00:00.000Z" }));
    expect(old.status).toBe(403);
    as("owner");
    const inv = `INV-LG-${tag()}`;
    const own = await legacyPOST(req("/api/sales", { productId: p, quantitySold: 1, pricePerUnit: 1, invoiceId: inv, overrideReason: "staff price" }));
    expect(own.status).toBe(201);
    expect(await exceptionsFor(inv)).toEqual([expect.objectContaining({ kind: "price_override", source: "legacy_sale", reason: "staff price" })]);
  });

  it("a repo caller that passes no authority gets none", async () => {
    const p = await freshProduct(1, 10);
    const codes: string[] = [];
    for (const attempt of [
      () => recordCartSale(tenantId, [{ productId: p, quantity: 1, pricePerUnit: 1 }], { branchId }),
      () => recordCartSale(tenantId, [{ productId: p, quantity: 5, pricePerUnit: 10 }], { branchId, allowOversell: true }),
      () => recordCartSale(tenantId, [{ productId: p, quantity: 1, pricePerUnit: 10 }], { branchId, customDate: new Date(Date.now() - BACKDATE_WINDOW_MS - 60_000) }),
      () => recordSale(tenantId, { productId: p, quantitySold: 1, pricePerUnit: 1, branchId }),
    ]) {
      try {
        await attempt();
        codes.push("booked");
      } catch (e) {
        codes.push(isDomainError(e) ? e.code : String(e));
      }
    }
    expect(codes).toEqual(["PRICE_OVERRIDE_FORBIDDEN", "OVERSELL_FORBIDDEN", "BACKDATE_FORBIDDEN", "PRICE_OVERRIDE_FORBIDDEN"]);
    expect(await stockOf(p)).toBe(1);
  });

  it("piaster-exact comparison: 12.35 list accepts 12.35 and refuses 12.34", async () => {
    const p = await freshProduct(5, 12.35);
    await expect(
      recordCartSale(tenantId, [{ productId: p, quantity: 1, pricePerUnit: 12.35 }], { branchId, authority: NO_SALE_AUTHORITY }),
    ).resolves.toMatchObject({ total: 12.35 });
    await expect(
      recordCartSale(tenantId, [{ productId: p, quantity: 1, pricePerUnit: 12.34 }], { branchId, authority: NO_SALE_AUTHORITY }),
    ).rejects.toMatchObject({ code: "PRICE_OVERRIDE_FORBIDDEN" });
  });
});

// ─── SEC-06 sibling: PATCH /api/sales/[id] ─────────────────────────────────

describe.skipIf(!hasTestDb)("SEC-06 sibling — PATCH /api/sales/[id] (modify_sales holders)", () => {
  async function saleOf(qtyStock: number, price = 100) {
    const p = await freshProduct(qtyStock, price);
    const r = await recordCartSale(tenantId, [{ productId: p, quantity: 1, pricePerUnit: price }], {
      branchId,
      authority: NO_SALE_AUTHORITY,
      invoiceId: `INV-ED-${tag()}`,
    });
    return { productId: p, saleId: r.saleIds[0]!, invoiceId: r.invoiceId };
  }
  const patch = (id: string, body: unknown) =>
    salePATCH(req(`/api/sales/${id}`, body, "PATCH"), { params: Promise.resolve({ id }) });

  for (const role of ["owner", "admin", "supervisor", "custom"] as const) {
    it(`${role}: price edit off list needs override_price; back to list is a correction`, async () => {
      const s = await saleOf(5);
      as(role);
      const off = await patch(s.saleId, { pricePerUnit: 1 });
      expect(off.status).toBe(MAY_EXCEPT[role] ? 200 : 403);
      if (MAY_EXCEPT[role]) {
        expect(await exceptionsFor(s.invoiceId)).toEqual([
          expect.objectContaining({ kind: "price_override", source: "sale_edit", original_value: "100.00", overridden_value: "1.00" }),
        ]);
        expect((await patch(s.saleId, { pricePerUnit: 100 })).status).toBe(200);
      }
      // Unchanged price (the edit modal always sends it) is never an override.
      expect((await patch(s.saleId, { pricePerUnit: MAY_EXCEPT[role] ? 100 : 100, note: "n" })).status).toBe(200);
    });

    it(`${role}: date moved to 2024 needs backdate_sales; future refused`, async () => {
      const s = await saleOf(5);
      as(role);
      expect((await patch(s.saleId, { saleDate: "2024-01-01T00:00:00.000Z" })).status).toBe(MAY_EXCEPT[role] ? 200 : 403);
      expect((await patch(s.saleId, { saleDate: new Date(Date.now() + 3 * 86400_000).toISOString() })).status).toBe(400);
    });

    it(`${role}: quantity raised past the shelf needs oversell (was a silent floor at 0)`, async () => {
      const s = await saleOf(3); // 3 on the shelf, 1 sold → 2 left
      as(role);
      const res = await patch(s.saleId, { quantitySold: 50 });
      if (MAY_EXCEPT[role]) {
        expect(res.status).toBe(200);
        expect(await stockOf(s.productId)).toBe(0);
      } else {
        expect(res.status).toBe(400);
        expect(((await res.json()) as { error: string }).error).toBe("INSUFFICIENT_STOCK");
        expect(await stockOf(s.productId)).toBe(2);
      }
      // Within stock stays an ordinary edit for everyone with modify_sales.
      expect((await patch(s.saleId, { quantitySold: 2 })).status).toBe(200);
    });
  }

  it("cashier cannot edit at all (modify_sales)", async () => {
    const s = await saleOf(5);
    as("cashier");
    expect((await patch(s.saleId, { note: "x" })).status).toBe(403);
  });
});

// ─── sale_exceptions is append-only ──────────────────────────────────────────

describe.skipIf(!hasTestDb)("sale_exceptions is append-only and tenant-scoped", () => {
  it("UPDATE and DELETE are refused; another tenant sees nothing", async () => {
    const p = await freshProduct(5, 100);
    const r = await recordCartSale(tenantId, [{ productId: p, quantity: 1, pricePerUnit: 1 }], {
      branchId,
      authority: saleAuthorityFor({ role: "owner", permissions: [] }),
    });
    const ex = await exceptionsFor(r.invoiceId);
    expect(ex).toHaveLength(1);
    // App role (withTenant): UPDATE / DELETE are not granted (0085, re-asserted
    // by role-config) — refused outright; where a DB still carried the grant,
    // RLS has no UPDATE / DELETE policy, so nothing would match. Either way
    // nothing changes.
    const deniedOrNoop = (q: Promise<unknown>) =>
      q.catch((e: unknown) => {
        const code = (e as { code?: string; cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code;
        if (code !== "42501") throw e;
      });
    await deniedOrNoop(withTenant(tenantId, (tx) => tx.execute(sql`UPDATE sale_exceptions SET reason = 'x' WHERE tenant_id = ${tenantId}`)));
    await deniedOrNoop(withTenant(tenantId, (tx) => tx.execute(sql`DELETE FROM sale_exceptions WHERE tenant_id = ${tenantId}`)));
    expect(await exceptionsFor(r.invoiceId)).toEqual([expect.objectContaining({ reason: null })]);
    // BYPASSRLS admin pool (getAdminDb): the append-only trigger refuses.
    const admin = getAdminDb();
    const refusal = (q: Promise<unknown>) =>
      q.then(
        () => "allowed",
        (e: { cause?: { message?: string } }) => String(e.cause?.message ?? e),
      );
    expect(await refusal(admin.execute(sql`UPDATE sale_exceptions SET reason = 'x' WHERE tenant_id = ${tenantId}`))).toMatch(/append-only/);
    expect(await refusal(admin.execute(sql`DELETE FROM sale_exceptions WHERE tenant_id = ${tenantId}`))).toMatch(/append-only/);
    expect(await exceptionsFor(r.invoiceId)).toHaveLength(1);
    // A tenant purge (ON DELETE CASCADE) still removes its rows.
    const [gone] = await admin.insert(tenants).values({ name: "Purge", slug: `purge-${tag()}` }).returning({ id: tenants.id });
    await admin.execute(sql`INSERT INTO sale_exceptions (tenant_id, kind, source, original_value, overridden_value)
                            VALUES (${gone!.id}, 'backdate', 'cart', 'a', 'b')`);
    await admin.delete(tenants).where(eq(tenants.id, gone!.id));
    const left = (await admin.execute(sql`SELECT count(*)::int AS n FROM sale_exceptions WHERE tenant_id = ${gone!.id}`)) as unknown as Array<{ n: number }>;
    expect(left[0]!.n).toBe(0);
    const other = await withTenant("00000000-0000-4000-8000-000000000000", (tx) =>
      tx.execute(sql`SELECT count(*)::int AS n FROM sale_exceptions WHERE tenant_id = ${tenantId}`),
    );
    expect((other as unknown as Array<{ n: number }>)[0]!.n).toBe(0);
  });
});

// ─── SEC-12: returns derive the product from the sale line ──────────────────

describe.skipIf(!hasTestDb)("SEC-12 returns", () => {
  async function soldLine(qty: number) {
    const widget = await freshProduct(10, 20);
    const r = await recordCartSale(tenantId, [{ productId: widget, quantity: qty, pricePerUnit: 20 }], { branchId, authority: NO_SALE_AUTHORITY });
    return { widget, saleId: r.saleIds[0]! };
  }

  for (const role of ["owner", "admin", "supervisor"] as const) {
    it(`${role}: a body naming another product is refused and restocks nothing`, async () => {
      const { widget, saleId } = await soldLine(2);
      const gadget = await freshProduct(0, 500);
      as(role);
      const res = await returnPOST(req("/api/returns", { saleId, productId: gadget, returnedQuantity: 1, reason: "x" }));
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe("RETURN_PRODUCT_MISMATCH");
      expect(await stockOf(gadget)).toBe(0);
      expect(await stockOf(widget)).toBe(8);
      // Batch path, same refusal, all-or-nothing.
      const batch = await returnBatchPOST(
        req("/api/returns/batch", { items: [{ saleId, productId: gadget, returnedQuantity: 1 }], reason: "x" }),
      );
      expect(batch.status).toBe(400);
      expect(await stockOf(gadget)).toBe(0);
      // The right product works and restocks the sold product.
      const ok = await returnPOST(req("/api/returns", { saleId, productId: widget, returnedQuantity: 1, reason: "x" }));
      expect(ok.status).toBe(201);
      expect(await stockOf(widget)).toBe(9);
    });
  }

  it("cashier cannot record returns", async () => {
    const { widget, saleId } = await soldLine(1);
    as("cashier");
    const res = await returnPOST(req("/api/returns", { saleId, productId: widget, returnedQuantity: 1, reason: "x" }));
    expect(res.status).toBe(403);
  });

  it("partial returns and the over-return cap still hold", async () => {
    const { widget, saleId } = await soldLine(3);
    await recordReturn(tenantId, { saleId, productId: widget, returnedQuantity: 2, reason: "p" });
    await expect(recordReturn(tenantId, { saleId, productId: widget, returnedQuantity: 2, reason: "p" })).rejects.toMatchObject({
      code: "RETURN_EXCEEDS_SOLD",
    });
    await recordReturns(tenantId, [{ saleId, productId: widget, returnedQuantity: 1 }], "p");
    expect(await stockOf(widget)).toBe(10);
  });

  it("concurrent returns on one line never exceed what was sold", async () => {
    const { widget, saleId } = await soldLine(3);
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => recordReturn(tenantId, { saleId, productId: widget, returnedQuantity: 1, reason: "c" })),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect(await stockOf(widget)).toBe(10);
    const [line] = await withTenant(tenantId, (tx) =>
      tx.select({ rq: sales.returnedQuantity }).from(sales).where(and(eq(sales.tenantId, tenantId), eq(sales.id, saleId))),
    );
    expect(line!.rq).toBe(3);
  });
});

// ─── SEC-25: loyalty wallet redemption under concurrency ────────────────────

describe.skipIf(!hasTestDb)("SEC-25 loyalty wallet", () => {
  async function seedWallet(phone: string, credit: string, points = 0) {
    await withTenant(tenantId, (tx) =>
      tx.insert(customerWallets).values({ tenantId, branchId, customerPhone: phone, points, credit }),
    );
  }
  async function wallet(phone: string) {
    return withTenant(tenantId, async (tx) => {
      const [w] = await tx
        .select()
        .from(customerWallets)
        .where(and(eq(customerWallets.tenantId, tenantId), eq(customerWallets.branchId, branchId), eq(customerWallets.customerPhone, phone)));
      const ev = await tx
        .select()
        .from(customerWalletEvents)
        .where(and(eq(customerWalletEvents.tenantId, tenantId), eq(customerWalletEvents.customerPhone, phone)));
      return { credit: Number(w!.credit), points: w!.points, redeems: ev.filter((e) => e.kind === "credit_redeem" || e.kind === "points_redeem") };
    });
  }
  const phone = () => `+2010${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;

  it("two concurrent carts redeeming the same 100 EGP credit: exactly one succeeds", async () => {
    const ph = phone();
    await seedWallet(ph, "100.00");
    // Different products per till: a shared product's row lock would
    // serialise the carts and hide the wallet race.
    const ps = [await freshProduct(10, 100), await freshProduct(10, 100)];
    const results = await Promise.allSettled(
      ps.map((p) =>
        recordCartSale(tenantId, [{ productId: p, quantity: 1, pricePerUnit: 100 }], {
          branchId,
          authority: NO_SALE_AUTHORITY,
          paymentMethod: "deferred",
          customerPhone: ph,
          applyCreditEgp: 100,
        }),
      ),
    );
    const ok = results.filter((r) => r.status === "fulfilled");
    const refused = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(ok).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(refused[0]!.reason).toMatchObject({ code: "LOYALTY_BALANCE_SHORT", httpStatus: 409 });
    const w = await wallet(ph);
    expect(w.credit).toBe(0);
    expect(w.redeems).toHaveLength(1);
    expect((await stockOf(ps[0]!)) + (await stockOf(ps[1]!))).toBe(19); // the refused cart rolled back
  });

  it("eight concurrent 30-point redemptions of a 100-point balance: three succeed", async () => {
    const ph = phone();
    await seedWallet(ph, "0.00", 100);
    await withTenant(tenantId, (tx) =>
      tx.update(shopSettings).set({ loyaltyEgpPerPoint: "0.10" }).where(and(eq(shopSettings.tenantId, tenantId), eq(shopSettings.branchId, branchId))),
    );
    const ps = await Promise.all(Array.from({ length: 8 }, () => freshProduct(5, 100)));
    const results = await Promise.allSettled(
      ps.map((p) =>
        recordCartSale(tenantId, [{ productId: p, quantity: 1, pricePerUnit: 100 }], {
          branchId,
          authority: NO_SALE_AUTHORITY,
          paymentMethod: "deferred",
          customerPhone: ph,
          redeemPoints: 30,
        }),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    const w = await wallet(ph);
    expect(w.points).toBe(10);
    expect(w.redeems).toHaveLength(3);
  });

  it("first-ever earn on two tills at once creates one wallet with both earns", async () => {
    const ph = phone();
    const ps = [await freshProduct(10, 100), await freshProduct(10, 100)];
    await withTenant(tenantId, (tx) =>
      tx.update(shopSettings).set({ loyaltyPointsPerEgp: "1" }).where(and(eq(shopSettings.tenantId, tenantId), eq(shopSettings.branchId, branchId))),
    );
    const results = await Promise.allSettled(
      ps.map((p) =>
        recordCartSale(tenantId, [{ productId: p, quantity: 1, pricePerUnit: 100 }], {
          branchId,
          authority: NO_SALE_AUTHORITY,
          paymentMethod: "cash",
          customerPhone: ph,
        }),
      ),
    );
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(0);
    expect((await wallet(ph)).points).toBe(200);
  });
});

// keep `can` referenced for readers: the session fake applies it verbatim.
void can;
