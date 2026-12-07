// Field report (Android, 2026-12): editing a counted line in the inventory
// count sheet and pressing "update" showed "تعذّر حفظ العدّ" (count could not
// be saved). Real route handlers + real Postgres; only the session is mocked.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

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
    requirePermissionWithBranch: async () => ok(),
    requirePermissionWithBranchEnforced: async () => ok(),
  };
});

const fx = await import("./payroll-fixtures");
const createRoute = await import("@/app/api/inventory-counts/route");
const countRoute = await import("@/app/api/inventory-counts/[id]/route");
const lineRoute = await import("@/app/api/inventory-counts/[id]/lines/[productId]/route");
const cancelRoute = await import("@/app/api/inventory-counts/[id]/cancel/route");

let T: Awaited<ReturnType<typeof fx.seedPayrollTenant>>;
let productId = "";
let countId = "";

const req = (path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    ...(body !== undefined
      ? { body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json", ...headers } }
      : { headers }),
  });

async function put(body: unknown, headers: Record<string, string> = {}) {
  const res = await lineRoute.PUT(req(`/api/inventory-counts/${countId}/lines/${productId}`, "PUT", body, headers), {
    params: Promise.resolve({ id: countId, productId }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

beforeAll(async () => {
  T = await fx.seedPayrollTenant("countsave");
  principal.value = { tenantId: T.tenantId, userId: T.ownerId, branchId: T.branchId, role: "owner", permissions: [] };
  productId = await fx.seedProduct(T.tenantId, {
    branchId: T.branchId,
    categoryId: T.categoryId,
    name: "بوليصة",
    price: 10,
    cost: 5,
  });
  const res = await createRoute.POST(req("/api/inventory-counts", "POST", { scope: { kind: "all", value: null } }));
  expect(res.status).toBe(201);
  countId = ((await res.json()) as { countId: string }).countId;
});

afterAll(async () => {
  await T?.cleanup();
});

describe("PUT /api/inventory-counts/[id]/lines/[productId]", () => {
  it("first save then an update of the same line both succeed (current app body)", async () => {
    const first = await put({ countedQty: 11, source: "scan" });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const again = await put({ countedQty: 11, source: "manual" });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    const got = await countRoute.GET(req(`/api/inventory-counts/${countId}`), { params: Promise.resolve({ id: countId }) });
    const data = (await got.json()) as { lines: Array<{ productId: string; countedQty: number }> };
    expect(data.lines.find((l) => l.productId === productId)?.countedQty).toBe(11);
  });

  it("accepts every body an installed app build sends (numbers, numeric/Arabic-digit strings, no source, extra keys)", async () => {
    for (const body of [
      { countedQty: 5, source: "manual" },
      { countedQty: "7", source: "scan" },
      { countedQty: "١٢", source: "manual" },
      { countedQty: 3 }, // source omitted → manual
      { countedQty: 4, source: "manual", force: false, note: "x" },
    ]) {
      const r = await put(body);
      expect(r.status, `${JSON.stringify(body)} → ${JSON.stringify(r.body)}`).toBe(200);
    }
  });

  it("still validates: a bad value is the 400 field contract", async () => {
    const r = await put({ countedQty: 1.5, source: "manual" });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("VALIDATION_ERROR");
    expect((r.body.fields as Array<{ path: string }>)[0]!.path).toBe("countedQty");
    expect((await put({ countedQty: 2, source: "voice" })).status).toBe(400);
  });

  it("a refusal carries a sentence the app shows instead of its generic line", async () => {
    // Unknown product id: COUNT_NOT_FOUND (product_missing) → product sentence.
    const ghost = "00000000-0000-4000-8000-000000000000";
    const res = await lineRoute.PUT(req(`/api/inventory-counts/${countId}/lines/${ghost}`, "PUT", { countedQty: 1, source: "manual" }), {
      params: Promise.resolve({ id: countId, productId: ghost }),
    });
    expect(res.status).toBe(404);
    const b = (await res.json()) as { error: string; detail?: string };
    expect(b.error).toBe("COUNT_NOT_FOUND");
    expect(b.detail).toMatch(/المنتج/);

    // A cancelled count: INVALID_STATUS with its own sentence (English on request).
    const c = await cancelRoute.POST(req(`/api/inventory-counts/${countId}/cancel`, "POST", {}), {
      params: Promise.resolve({ id: countId }),
    });
    expect(c.status).toBeLessThan(300);
    const closed = await put({ countedQty: 1, source: "manual" }, { "accept-language": "en" });
    expect(closed.status).toBe(409);
    expect(closed.body.error).toBe("INVALID_STATUS");
    expect(closed.body.detail).toMatch(/closed/);
  });
});
