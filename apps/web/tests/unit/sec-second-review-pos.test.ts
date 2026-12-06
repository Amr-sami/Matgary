/**
 * Second security review — POS / AI / finance fixes (M-1, M-2, M-3, L-C1,
 * L-C2, L-C5, L-C7) plus the owner exception view. Same fixture as
 * sale-exceptions-repo.test.ts (copied, not shared, so neither suite depends
 * on the other's tenant).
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
    requirePermission: vi.fn(gate),
  };
});
vi.mock("@/lib/api/tenant-rate-limit", () => ({
  checkTenantRateLimit: vi.fn(async () => ({ ok: true })),
}));
const activity = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
vi.mock("@/lib/repo/activity", () => ({
  logActivity: vi.fn(async (input: Record<string, unknown>) => {
    activity.calls.push(input);
  }),
  insertActivityRow: vi.fn(async () => undefined),
}));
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
import { recordCartSale } from "@/lib/repo/operations";
import { seedCornerStorePreset } from "@/lib/seeds/cornerstore";
import { NO_SALE_AUTHORITY } from "@/lib/sales/exceptions";
import { POST as cartPOST } from "@/app/api/sales/cart/route";
import { POST as legacyPOST } from "@/app/api/sales/route";
import { PATCH as salePATCH } from "@/app/api/sales/[id]/route";
import { PATCH as productPATCH } from "@/app/api/products/[id]/route";
import { POST as brandPOST } from "@/app/api/brands/route";
import { GET as exceptionsGET } from "@/app/api/sales/exceptions/route";
import { commitImport } from "@/lib/repo/product-import";
import { stripCost } from "@/lib/finance/visibility";
import { getShopPulse } from "@/lib/ai/tools/reasoning";
import { previewUpdateReceiptSettings } from "@/lib/ai/tools/receipts";
import { replaceRows } from "@/lib/ai/import/session";
import { claimImportSession } from "@/lib/ai/import/binding";
import { aiImportSessions } from "@/lib/db/schema";
import { readFileSync } from "node:fs";
import path from "node:path";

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
      SELECT kind, source, actor_user_id, product_id, sale_id, original_value, overridden_value, reason,
             percent::float8 AS percent, detail
        FROM sale_exceptions WHERE tenant_id = ${tenantId} AND invoice_id = ${invoiceId}
       ORDER BY kind`)) as unknown as Array<{
      kind: string;
      source: string;
      actor_user_id: string | null;
      product_id: string | null;
      original_value: string;
      overridden_value: string;
      reason: string | null;
      sale_id: string | null;
      percent: number | null;
      detail: Record<string, unknown> | null;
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


async function exceptionsForProduct(productId: string) {
  return withTenant(tenantId, async (tx) =>
    (await tx.execute(sql`
      SELECT kind, source, actor_user_id, sale_id, invoice_id, original_value, overridden_value, detail
        FROM sale_exceptions WHERE tenant_id = ${tenantId} AND product_id = ${productId}
       ORDER BY created_at`)) as unknown as Array<{
      kind: string;
      source: string;
      actor_user_id: string | null;
      sale_id: string | null;
      invoice_id: string | null;
      original_value: string;
      overridden_value: string;
      detail: Record<string, unknown> | null;
    }>,
  );
}

async function priceTrail(productId: string) {
  return withTenant(tenantId, async (tx) =>
    (await tx.execute(sql`
      SELECT actor_user_id, source, old_price::text AS old_price, new_price::text AS new_price
        FROM product_price_changes WHERE tenant_id = ${tenantId} AND product_id = ${productId}
       ORDER BY created_at`)) as unknown as Array<{ actor_user_id: string | null; source: string; old_price: string; new_price: string }>,
  );
}

const patchProduct = (id: string, body: unknown) =>
  productPATCH(req(`/api/products/${id}`, body, "PATCH"), { params: Promise.resolve({ id }) });
const patchSale = (id: string, body: unknown) =>
  salePATCH(req(`/api/sales/${id}`, body, "PATCH"), { params: Promise.resolve({ id }) });

beforeEach(() => {
  activity.calls.length = 0;
});

// ─── M-1: discounts by non-owners are audited on every sale path ────────────

describe.skipIf(!hasTestDb)("M-1 discounts are audited, never capped", () => {
  it("legacy POST /api/sales: a cashier's 100 % discount books (0 total) and is recorded with percent", async () => {
    const p = await freshProduct(5, 40);
    as("cashier");
    const inv = `INV-M1L-${tag()}`;
    const res = await legacyPOST(
      req("/api/sales", { productId: p, quantitySold: 1, pricePerUnit: 40, discountType: "percentage", discountValue: 100, invoiceId: inv }),
    );
    expect(res.status).toBe(201);
    const ex = await exceptionsFor(inv);
    expect(ex).toEqual([
      expect.objectContaining({ kind: "discount", source: "legacy_sale", original_value: "40.00", overridden_value: "0.00", percent: 100 }),
    ]);
    expect(ex[0].detail).toMatchObject({ scope: "line", discountType: "percentage", discountValue: 100, discountAmount: 40 });
  });

  it("offline replay (X-Outbox-Replay) of a discounted cart is audited the same way", async () => {
    const p = await freshProduct(5, 100);
    as("cashier");
    const inv = `INV-M1R-${tag()}`;
    const res = await cartPOST(
      req(
        "/api/sales/cart",
        { lines: [{ productId: p, quantity: 1, pricePerUnit: 100, lineDiscountType: "fixed", lineDiscountValue: 99.99 }], options: { invoiceId: inv } },
        "POST",
        { "Idempotency-Key": `K${tag()}${tag()}`, "X-Outbox-Replay": "1" },
      ),
    );
    expect(res.status).toBe(201);
    // The response total is a JS float (pre-existing; the row is numeric(12,2)).
    expect(((await res.json()) as { total: number }).total).toBeCloseTo(0.01, 6);
    expect(await exceptionsFor(inv)).toEqual([
      expect.objectContaining({ kind: "discount", source: "cart", product_id: p, original_value: "100.00", overridden_value: "0.01", percent: 99.99 }),
    ]);
  });

  it("sale edit: a supervisor setting a discount is audited with the previous values; a quantity-only edit is not", async () => {
    const p = await freshProduct(10, 100);
    const r = await recordCartSale(tenantId, [{ productId: p, quantity: 1, pricePerUnit: 100 }], {
      branchId,
      authority: NO_SALE_AUTHORITY,
      invoiceId: `INV-M1E-${tag()}`,
    });
    as("supervisor");
    expect((await patchSale(r.saleIds[0]!, { discountType: "fixed", discountValue: 30 })).status).toBe(200);
    let ex = await exceptionsFor(r.invoiceId);
    expect(ex).toEqual([
      expect.objectContaining({ kind: "discount", source: "sale_edit", original_value: "100.00", overridden_value: "70.00", percent: 30 }),
    ]);
    expect(ex[0].detail).toMatchObject({ previousDiscountAmount: 0, previousTotal: 100 });
    expect((await patchSale(r.saleIds[0]!, { quantitySold: 2 })).status).toBe(200);
    ex = await exceptionsFor(r.invoiceId);
    expect(ex).toHaveLength(1);
  });

  it("the owner's own discounts are not recorded and the math is unchanged", async () => {
    const p = await freshProduct(5, 100);
    as("owner");
    const inv = `INV-M1O-${tag()}`;
    const r = await cart({
      lines: [{ productId: p, quantity: 1, pricePerUnit: 100, lineDiscountType: "percentage", lineDiscountValue: 50 }],
      options: { invoiceId: inv },
    });
    expect(r.status).toBe(201);
    expect(r.body.total).toBe(50);
    expect(await exceptionsFor(inv)).toHaveLength(0);
  });
});

// ─── M-2: list-price trail and the price-around-sale pattern ─────────────────

describe.skipIf(!hasTestDb)("M-2 list-price changes around a sale", () => {
  it("supervisor: drop price → ring it → restore is recorded on both sides; activity has old → new", async () => {
    const p = await freshProduct(10, 100);
    as("supervisor");
    expect((await patchProduct(p, { price: 0.01 })).status).toBe(200);
    const priceLog = activity.calls.find((c) => c.action === "product.price_change");
    expect(priceLog?.metadata).toMatchObject({ price: { from: 100, to: 0.01 }, source: "product_patch" });

    const inv = `INV-M2-${tag()}`;
    const sale = await cart({ lines: [{ productId: p, quantity: 3, pricePerUnit: 0.01 }], options: { invoiceId: inv } });
    expect(sale.status).toBe(201);
    expect(sale.body.total).toBe(0.03);
    expect((await patchProduct(p, { price: 100 })).status).toBe(200);

    expect(await priceTrail(p)).toEqual([
      { actor_user_id: userIds.supervisor, source: "product_patch", old_price: "100.00", new_price: "0.01" },
      { actor_user_id: userIds.supervisor, source: "product_patch", old_price: "0.01", new_price: "100.00" },
    ]);
    const ex = (await exceptionsForProduct(p)).filter((e) => e.kind === "price_change_near_sale");
    expect(ex).toHaveLength(2);
    expect(ex[0]).toMatchObject({ source: "cart", invoice_id: inv, original_value: "100.00", overridden_value: "0.01" });
    expect(ex[0].detail).toMatchObject({ side: "lowered_before_sale", listPriceBefore: 100, listPriceAfter: 0.01 });
    expect(ex[1]).toMatchObject({ source: "price_change", invoice_id: inv, original_value: "100.00", overridden_value: "0.01" });
    expect(ex[1].detail).toMatchObject({ side: "raised_after_sale", quantity: 3 });
    expect(ex[1].sale_id).toBe((sale.body.saleIds as string[])[0]);
  });

  it("the owner (override_price) doing the same leaves the trail but no exception", async () => {
    const p = await freshProduct(10, 100);
    as("owner");
    await patchProduct(p, { price: 1 });
    expect((await cart({ lines: [{ productId: p, quantity: 1, pricePerUnit: 1 }] })).status).toBe(201);
    await patchProduct(p, { price: 100 });
    expect(await priceTrail(p)).toHaveLength(2);
    expect((await exceptionsForProduct(p)).filter((e) => e.kind === "price_change_near_sale")).toHaveLength(0);
  });

  it("a cost change is logged as costPrice (stripped for viewers without view_cost); unchanged price writes no trail", async () => {
    const p = await freshProduct(10, 100);
    as("owner");
    await patchProduct(p, { costPrice: 60, price: 100 });
    expect(await priceTrail(p)).toHaveLength(0);
    const log = activity.calls.find((c) => c.action === "product.price_change");
    expect(log?.metadata).toMatchObject({ costPrice: { from: null, to: 60 } });
    expect(stripCost([log])[0]).not.toHaveProperty("metadata.costPrice");
  });
});

// ─── L-C5: CSV import never writes / wipes cost without view_cost ────────────

describe.skipIf(!hasTestDb)("L-C5 CSV product import and cost", () => {
  async function categoryKey() {
    const rows = (await withTenant(tenantId, (tx) =>
      tx.execute(sql`SELECT key FROM categories WHERE id = ${categoryId}`),
    )) as unknown as Array<{ key: string }>;
    return rows[0]!.key;
  }
  async function costOf(id: string) {
    const rows = await withTenant(tenantId, (tx) =>
      tx.select({ c: products.costPrice }).from(products).where(and(eq(products.tenantId, tenantId), eq(products.id, id))),
    );
    return rows[0]!.c == null ? null : Number(rows[0]!.c);
  }

  it("without view_cost the cost column is ignored; an empty cost cell never wipes the stored cost", async () => {
    const key = await categoryKey();
    const sku = `SKU${tag()}`;
    const { id } = await addProduct(tenantId, branchId, { name: `Imp ${tag()}`, categoryId, quantity: 1, price: 10, costPrice: 7, lowStockThreshold: 0, sku });
    const ctx = { tenantId, branchId, actorUserId: userIds.supervisor };
    // Supervisor (no view_cost) tries to set cost 1 on update and create.
    const newSku = `SKU${tag()}`;
    const r1 = await commitImport(
      { ...ctx, canWriteCost: false },
      `sku,name,category,price,quantity,cost_price\n${sku},Imp A,${key},12,1,1\n${newSku},Imp B,${key},5,1,3\n`,
    );
    expect(r1.updated).toBe(1);
    expect(r1.created).toBe(1);
    expect(await costOf(id)).toBe(7);
    const created = await withTenant(tenantId, (tx) =>
      tx.select({ c: products.costPrice }).from(products).where(and(eq(products.tenantId, tenantId), eq(products.sku, newSku))),
    );
    expect(created[0]!.c).toBeNull();
    // Price change through the import lands in the trail.
    expect(await priceTrail(id)).toEqual([expect.objectContaining({ source: "csv_import", old_price: "10.00", new_price: "12.00" })]);
    // Owner, empty cost cell: kept.
    await commitImport({ ...ctx, actorUserId: userIds.owner, canWriteCost: true }, `sku,name,category,price,quantity,cost_price\n${sku},Imp A,${key},12,1,\n`);
    expect(await costOf(id)).toBe(7);
    // Owner with a value: written.
    await commitImport({ ...ctx, actorUserId: userIds.owner, canWriteCost: true }, `sku,name,category,price,quantity,cost_price\n${sku},Imp A,${key},12,1,8\n`);
    expect(await costOf(id)).toBe(8);
  });
});

// ─── L-C2: brand categoryId must be the tenant's own ─────────────────────────

describe.skipIf(!hasTestDb)("L-C2 brand categoryId ownership", () => {
  it("a category id that is not this tenant's is refused (400); its own is accepted", async () => {
    as("owner");
    const foreign = await brandPOST(req("/api/brands", { name: `B${tag()}`, categoryId: "00000000-0000-4000-8000-000000000001" }));
    expect(foreign.status).toBe(400);
    expect(((await foreign.json()) as { error: string }).error).toBe("CATEGORY_NOT_FOUND");
    const own = await brandPOST(req("/api/brands", { name: `B${tag()}`, categoryId }));
    expect(own.status).toBe(201);
  });
});

// ─── L-C1: replaceRows cannot reopen a claimed session ───────────────────────

describe.skipIf(!hasTestDb)("L-C1 import session edit vs claim", () => {
  async function session(status: string) {
    const [s] = await withTenant(tenantId, (tx) =>
      tx
        .insert(aiImportSessions)
        .values({
          tenantId,
          userId: userIds.owner,
          entityType: "products",
          fileName: "x.csv",
          mimeType: "text/csv",
          fileHash: `h${tag()}${tag()}`,
          fileSize: 1,
          status,
        })
        .returning({ id: aiImportSessions.id }),
    );
    return s.id;
  }
  async function statusOf(id: string) {
    const [s] = await withTenant(tenantId, (tx) =>
      tx.select({ s: aiImportSessions.status }).from(aiImportSessions).where(eq(aiImportSessions.id, id)),
    );
    return s.s;
  }

  it("an edit on a claimed or finished session is refused and the status is untouched", async () => {
    for (const st of ["importing", "completed", "partially_completed", "failed"]) {
      const id = await session(st);
      expect(await replaceRows({ tenantId, sessionId: id, rows: [] })).toBe(false);
      expect(await statusOf(id)).toBe(st);
    }
    // The executor may put back its own claim.
    const id = await session("importing");
    expect(await replaceRows({ tenantId, sessionId: id, rows: [], releaseClaim: true })).toBe(true);
    expect(await statusOf(id)).toBe("needs_input");
  });

  it("racing an edit against the claim: never both, and a claimed session stays claimed", async () => {
    for (let i = 0; i < 5; i++) {
      const id = await session("awaiting_confirmation");
      const [edited, claimed] = await Promise.all([
        replaceRows({ tenantId, sessionId: id, rows: [] }),
        claimImportSession({ tenantId, sessionId: id, userId: userIds.owner }),
      ]);
      expect(edited && claimed).toBe(false);
      expect(await statusOf(id)).toBe(claimed ? "importing" : "needs_input");
    }
  });
});

// ─── M-3: shop pulse never puts cost figures in text without view_cost ───────

describe.skipIf(!hasTestDb)("M-3 get_shop_pulse cost visibility", () => {
  it("admin level (view_insights, no view_cost) gets no inventory valuation and no tied-up value", async () => {
    // A never-sold product with a cost on file → dead stock with a cost value.
    await addProduct(tenantId, branchId, { name: `Dead ${tag()}`, categoryId, quantity: 50, price: 500, costPrice: 400, lowStockThreshold: 0 });
    const base = { tenantId, userId: userIds.admin, locale: "en" as const };
    const noCost = await getShopPulse.handler({ ...base, role: "staff", permissions: LEVEL_PERMISSIONS.admin } as never, {});
    expect(noCost.ok).toBe(true);
    const text = JSON.stringify(noCost);
    expect(text).not.toMatch(/Tied-up value|قيمة البضاعة النايمة|inventory value|قيمة المخزون/);
    const keys = ((noCost as { data: { signals: Array<{ key: string }> } }).data.signals).map((s) => s.key);
    expect(keys).not.toContain("inventory_value");
    const owner = await getShopPulse.handler({ ...base, userId: userIds.owner, role: "owner", permissions: [] } as never, {});
    const ownerKeys = ((owner as { data: { signals: Array<{ key: string }> } }).data.signals).map((s) => s.key);
    expect(ownerKeys).toContain("inventory_value");
    expect(JSON.stringify(owner)).toMatch(/Tied-up value/);
  });
});

// ─── L-C7: AI receipt settings need the REST write permission ────────────────

describe("L-C7 AI update_receipt_settings permission", () => {
  it("the preview tool and the confirm map both require manage_whatsapp", () => {
    expect(previewUpdateReceiptSettings.requiredPermission).toBe("manage_whatsapp");
    const confirm = readFileSync(path.join(process.cwd(), "app/api/ai/confirm/route.ts"), "utf8");
    expect(confirm).toMatch(/update_receipt_settings: "manage_whatsapp"/);
  });
});

// ─── owner view of the exception trail ───────────────────────────────────────

describe.skipIf(!hasTestDb)("GET /api/sales/exceptions (owner view)", () => {
  it("owner reads discount rows; a cashier is refused; a bad kind is a 400", async () => {
    const p = await freshProduct(5, 100);
    as("cashier");
    const inv = `INV-VIEW-${tag()}`;
    await cart({ lines: [{ productId: p, quantity: 1, pricePerUnit: 100, lineDiscountType: "fixed", lineDiscountValue: 10 }], options: { invoiceId: inv } });
    as("owner");
    const res = await exceptionsGET(new NextRequest("http://localhost/api/sales/exceptions?kind=discount&limit=200"));
    expect(res.status).toBe(200);
    const rows = ((await res.json()) as { rows: Array<Record<string, unknown>> }).rows;
    expect(rows.find((r) => r.invoiceId === inv)).toMatchObject({
      kind: "discount",
      actorUserId: userIds.cashier,
      originalValue: "100.00",
      overriddenValue: "90.00",
      percent: 10,
    });
    as("cashier");
    expect((await exceptionsGET(new NextRequest("http://localhost/api/sales/exceptions"))).status).toBe(403);
    as("owner");
    expect((await exceptionsGET(new NextRequest("http://localhost/api/sales/exceptions?kind=nope"))).status).toBe(400);
  });
});

void can;

// ─── L-C6: edit / void after a partial return ────────────────────────────────

describe.skipIf(!hasTestDb)("L-C6 stock after edit / void of a returned line", () => {
  async function soldAndReturned(sold: number, returned: number) {
    const p = await freshProduct(10, 100);
    const r = await recordCartSale(tenantId, [{ productId: p, quantity: sold, pricePerUnit: 100 }], {
      branchId,
      authority: NO_SALE_AUTHORITY,
    });
    const saleId = r.saleIds[0]!;
    if (returned > 0) {
      const { recordReturn } = await import("@/lib/repo/operations");
      await recordReturn(tenantId, { saleId, productId: p, returnedQuantity: returned, reason: "test" });
    }
    return { p, saleId };
  }

  it("void after a partial return restocks only the unreturned units", async () => {
    const { p, saleId } = await soldAndReturned(5, 2); // 10 − 5 + 2 = 7
    expect(await stockOf(p)).toBe(7);
    const { voidSale } = await import("@/lib/repo/operations");
    await voidSale(tenantId, saleId);
    expect(await stockOf(p)).toBe(10);
  });

  it("void with no return / after a full return is unchanged (restock all / nothing)", async () => {
    const { voidSale } = await import("@/lib/repo/operations");
    const a = await soldAndReturned(4, 0);
    await voidSale(tenantId, a.saleId);
    expect(await stockOf(a.p)).toBe(10);
    const b = await soldAndReturned(4, 4);
    expect(await stockOf(b.p)).toBe(10);
    await voidSale(tenantId, b.saleId);
    expect(await stockOf(b.p)).toBe(10);
  });

  it("bulk delete follows the same rule", async () => {
    const { bulkDeleteSales } = await import("@/lib/repo/operations");
    const { p, saleId } = await soldAndReturned(6, 1); // 10 − 6 + 1 = 5
    await bulkDeleteSales(tenantId, [saleId]);
    expect(await stockOf(p)).toBe(10);
  });

  it("an edit below the returned quantity is refused; at or above it the give-back is unchanged", async () => {
    const { p, saleId } = await soldAndReturned(5, 3); // stock 8
    as("owner");
    const bad = await patchSale(saleId, { quantitySold: 2 });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toBe("QUANTITY_BELOW_RETURNED");
    expect(await stockOf(p)).toBe(8);
    expect((await patchSale(saleId, { quantitySold: 4 })).status).toBe(200);
    expect(await stockOf(p)).toBe(9);
  });
});
