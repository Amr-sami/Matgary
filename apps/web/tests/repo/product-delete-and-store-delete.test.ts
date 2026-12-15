// Owner requests (2026-12-15):
//  - "Delete product" must work for products that already have sales. They
//    are archived (sales keep their RESTRICT foreign key) and leave every
//    catalogue list; products with no sales are removed outright.
//  - Deleting the store from the app happens immediately, not in 30 days.
// Real Postgres; only the session is mocked.

import { describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";

const principal = vi.hoisted(() => ({
  value: null as null | { tenantId: string; userId: string; branchId: string; role: string; permissions: string[] },
}));

vi.mock("@/lib/api/auth-helpers", () => {
  const ok = () => ({ ok: true as const, ctx: principal.value! });
  return {
    requireTenant: async () => ok(),
    requireTenantWithBranch: async () => ok(),
    requirePermission: async () => (principal.value ? ok() : { ok: false as const, response: NextResponse.json({}, { status: 401 }) }),
    requirePermissionAudited: async () => ok(),
    forbidDuringImpersonation: async () => null,
  };
});

const fx = await import("./payroll-fixtures");
const productRoute = await import("@/app/api/products/[id]/route");
const deleteRoute = await import("@/app/api/account/delete/route");
const { listProducts, listLowStockProducts } = await import("@/lib/repo/catalog");
const { withTenant, withTenantDirectory } = await import("@/lib/db");
const { products, sales, tenants, users } = await import("@/lib/db/schema");
const { db } = await import("@/lib/db");
const { cacheGet, cacheSet } = await import("@/lib/cache");
const { userContextKey } = await import("@/lib/session-revocation");

const del = (id: string) =>
  productRoute.DELETE(new NextRequest(`http://localhost/api/products/${id}`, { method: "DELETE" }), {
    params: Promise.resolve({ id }),
  });

describe("DELETE /api/products/[id]", () => {
  it("removes a product with no sales, and archives one with sales out of every list", async () => {
    const T = await fx.seedPayrollTenant("proddel");
    principal.value = { tenantId: T.tenantId, userId: T.ownerId, branchId: T.branchId, role: "owner", permissions: [] };
    const base = { branchId: T.branchId, categoryId: T.categoryId, price: 10, cost: 5 };
    const unsold = await fx.seedProduct(T.tenantId, { ...base, name: "unsold" });
    const sold = await fx.seedProduct(T.tenantId, { ...base, name: "sold" });
    await fx.recordSale(T.tenantId, {
      productId: sold,
      categoryId: T.categoryId,
      recordedByUserId: T.ownerId,
      totalPrice: 10,
      saleDate: new Date(),
      branchId: T.branchId,
    });
    // Low stock, so it would show in the low-stock list if not archived.
    await withTenant(T.tenantId, (tx) =>
      tx.update(products).set({ quantity: 0 }).where(eq(products.id, sold)),
    );

    expect((await del(unsold)).status).toBe(200);
    expect((await del(sold)).status).toBe(200);

    const rows = await withTenant(T.tenantId, (tx) =>
      tx.select({ id: products.id, archivedAt: products.archivedAt }).from(products).where(eq(products.tenantId, T.tenantId)),
    );
    expect(rows.find((r) => r.id === unsold)).toBeUndefined();
    expect(rows.find((r) => r.id === sold)?.archivedAt).toBeInstanceOf(Date);

    // The sale and its history stay.
    const saleRows = await withTenant(T.tenantId, (tx) =>
      tx.select({ id: sales.id }).from(sales).where(and(eq(sales.tenantId, T.tenantId), eq(sales.productId, sold))),
    );
    expect(saleRows).toHaveLength(1);

    expect((await listProducts(T.tenantId, T.branchId)).map((p) => p.id)).not.toContain(sold);
    expect((await listLowStockProducts(T.tenantId, T.branchId)).map((p) => p.id)).not.toContain(sold);

    // A second delete of the archived product is a 404, not a second archive.
    expect((await del(sold)).status).toBe(404);
  });
});

describe("POST /api/account/delete", () => {
  it("deletes the store and its accounts immediately, so the email is free again", async () => {
    const T = await fx.seedPayrollTenant("storedel");
    // A cached context naming the store, as a signed-in owner would have.
    await cacheSet(userContextKey(T.ownerId), { tenantId: T.tenantId }, 60);
    principal.value = { tenantId: T.tenantId, userId: T.ownerId, branchId: T.branchId, role: "owner", permissions: [] };
    const [t] = await withTenantDirectory((tx) =>
      tx.select({ slug: tenants.slug }).from(tenants).where(eq(tenants.id, T.tenantId)),
    );
    const res = await deleteRoute.POST(
      new NextRequest("http://localhost/api/account/delete", {
        method: "POST",
        body: JSON.stringify({ confirmSlug: t!.slug }),
        headers: { "content-type": "application/json" },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: true });
    const left = await withTenantDirectory((tx) =>
      tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.id, T.tenantId)),
    );
    expect(left).toHaveLength(0);
    const owner = await db.select({ id: users.id }).from(users).where(eq(users.id, T.ownerId));
    expect(owner).toHaveLength(0);
    // The cache no longer names the deleted store.
    expect(await cacheGet(userContextKey(T.ownerId))).toBeNull();
  });
});
