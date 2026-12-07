// SEC-08 / SEC-09 / SEC-10 — server-side money visibility, per role, through
// the real route handlers and the real Postgres repos.
//
// Only the session lookup is mocked (auth-helpers + branch context): every
// route runs its own permission check and its own redaction against data the
// repos read from the DB. Roles use the real level presets from
// lib/permissions.ts, so a preset change is reflected here automatically.
//
// The rules under test (lib/finance/visibility.ts):
//   1. aggregate profit / margin / COGS        → view_profit (nulled otherwise)
//   2. unit cost (costPrice, costPriceAtSale)  → view_cost   (key removed)
//   3. per-product profit / margin            → view_cost AND view_profit
// Owner holds everything implicitly; view_cost is in no level preset.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

import { LEVEL_PERMISSIONS, can, type Permission } from "@/lib/permissions";

const principal = vi.hoisted(() => ({
  value: null as null | {
    tenantId: string;
    userId: string;
    branchId: string;
    branchName: string;
    role: string;
    permissions: string[];
  },
}));

vi.mock("@/lib/api/auth-helpers", () => {
  const ok = () => ({ ok: true as const, ctx: principal.value! });
  const gate = (perm: Permission) =>
    can(principal.value as never, perm)
      ? ok()
      : {
          ok: false as const,
          response: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
        };
  return {
    requireTenant: async () => ok(),
    requireTenantWithBranch: async () => ok(),
    requirePermission: async (p: Permission) => gate(p),
    requirePermissionAudited: async (p: Permission) => gate(p),
    requirePermissionWithBranch: async (p: Permission) => gate(p),
    requirePermissionWithBranchEnforced: async (p: Permission) => gate(p),
  };
});
vi.mock("@/lib/api/branch-context", () => ({
  resolveBranchFilter: async () => ({ ok: true, branchId: null }),
  getAccessibleBranches: async () => [],
  resolveActiveBranch: async () => null,
}));

const { eq } = await import("drizzle-orm");
const { withTenant } = await import("@/lib/db");
const { products, sales } = await import("@/lib/db/schema");
const fx = await import("./payroll-fixtures");

const productsRoute = await import("@/app/api/products/route");
const productIdRoute = await import("@/app/api/products/[id]/route");
const productsBulkRoute = await import("@/app/api/products/bulk/route");
const v1Products = await import("@/app/api/v1/products/route");
const salesRoute = await import("@/app/api/sales/route");
const saleIdRoute = await import("@/app/api/sales/[id]/route");
const salesHistory = await import("@/app/api/sales/history/route");
const monthly = await import("@/app/api/reports/monthly/route");
const weekly = await import("@/app/api/reports/weekly/route");
const daily = await import("@/app/api/reports/daily/route");
const insightsOverview = await import("@/app/api/insights/overview/route");
const insightsDeep = await import("@/app/api/insights/deep/route");
const finOverview = await import("@/app/api/financials/overview/route");
const finPnl = await import("@/app/api/financials/pnl/route");
const finProducts = await import("@/app/api/financials/profitability/products/route");
const finCategories = await import("@/app/api/financials/profitability/categories/route");
const finTrends = await import("@/app/api/financials/trends/route");

type Role = "owner" | "admin" | "supervisor" | "cashier" | "costViewer" | "financeOnly";
const PERMS: Record<Role, string[]> = {
  owner: [],
  admin: LEVEL_PERMISSIONS.admin,
  supervisor: LEVEL_PERMISSIONS.supervisor,
  cashier: LEVEL_PERMISSIONS.cashier,
  // An employee the owner explicitly trusted with cost (owner-granted key).
  costViewer: [...LEVEL_PERMISSIONS.supervisor, "view_cost", "view_profit"],
  // Custom set: sees the Financials section but not profit.
  financeOnly: ["view_financials", "view_insights"],
};

let T: Awaited<ReturnType<typeof fx.seedPayrollTenant>>;
let productId = "";
let saleId = "";
const now = new Date();

function as(role: Role) {
  principal.value = {
    tenantId: T.tenantId,
    userId: T.ownerId,
    branchId: T.branchId,
    branchName: "Main",
    role: role === "owner" ? "owner" : "staff",
    permissions: PERMS[role],
  };
}

const req = (path: string, init?: { method?: string; body?: unknown }) =>
  new NextRequest(`http://localhost${path}`, {
    method: init?.method ?? "GET",
    ...(init?.body !== undefined
      ? { body: JSON.stringify(init.body), headers: { "content-type": "application/json" } }
      : {}),
  });

async function json(res: Response | Promise<Response>) {
  const r = await res;
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
}

/** Every key name anywhere in a JSON value. */
function keysDeep(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) v.forEach((x) => keysDeep(x, out));
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      out.add(k);
      keysDeep(x, out);
    }
  }
  return out;
}

const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
function isoWeek(d: Date): string {
  const t = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = t.getDay() || 7;
  t.setDate(t.getDate() + 4 - dow);
  const y = t.getFullYear();
  const week = Math.ceil(((t.getTime() - new Date(y, 0, 1).getTime()) / 86_400_000 + 1) / 7);
  return `${y}-W${String(week).padStart(2, "0")}`;
}

beforeAll(async () => {
  T = await fx.seedPayrollTenant("secfin");
  productId = await fx.seedProduct(T.tenantId, {
    branchId: T.branchId,
    categoryId: T.categoryId,
    name: "Cost Widget",
    price: 100,
    cost: 60,
  });
  saleId = await fx.recordSale(T.tenantId, {
    productId,
    categoryId: T.categoryId,
    recordedByUserId: T.ownerId,
    totalPrice: 200,
    quantity: 2,
    saleDate: new Date(now.getTime() - 60_000),
    branchId: T.branchId,
  });
  await withTenant(T.tenantId, (tx) =>
    tx.update(sales).set({ costPriceAtSale: "60" }).where(eq(sales.id, saleId)),
  );
});

afterAll(async () => {
  await T?.cleanup();
});

// ── SEC-09: unit cost on catalogue + sales reads ────────────────────────────

describe("SEC-09 cost fields per role (products, sales)", () => {
  const COST_KEYS = ["costPrice", "costPriceAtSale"];
  const cases: Array<[Role, boolean]> = [
    ["owner", true],
    ["costViewer", true],
    ["admin", false],
    ["supervisor", false],
    ["cashier", false],
  ];

  it.each(cases)("%s → cost visible = %s on every product/sale read", async (role, sees) => {
    as(role);
    const reads = [
      await json(productsRoute.GET(req("/api/products"))),
      await json(v1Products.GET(req("/api/v1/products?limit=50"))),
      await json(salesRoute.GET(req("/api/sales"))),
      await json(salesRoute.GET(req("/api/sales?all=1"))),
      await json(salesRoute.GET(req("/api/sales?paginated=1"))),
      await json(saleIdRoute.GET(req(`/api/sales/${saleId}`), { params: Promise.resolve({ id: saleId }) })),
    ];
    for (const r of reads) expect(r.status).toBe(200);
    const keys = keysDeep(reads.map((r) => r.body));
    for (const k of COST_KEYS) expect(keys.has(k), `${role}: ${k}`).toBe(sees);

    const product = (reads[0]!.body.data as Array<Record<string, unknown>>).find((p) => p.id === productId)!;
    expect(product.price).toBe(100); // non-cost fields untouched
    if (sees) expect(product.costPrice).toBe(60); // authorised value unchanged
  });

  it.each(cases)("%s → POS sales-history: line cost and profit/loss cards", async (role, sees) => {
    as(role);
    const start = now.getTime() - 86_400_000;
    const { status, body } = await json(
      salesHistory.POST(
        req("/api/sales/history", {
          method: "POST",
          body: {
            filters: {
              start, end: null, category: null, gender: null, brand: null, status: "all",
              discountOnly: false, collectionsOn: false, pay: null, collection: null,
              query: "", sort: "newest",
            },
            page: 1, pageSize: 50, tz: "Africa/Cairo",
            dayStarts: [start, now.getTime() + 86_400_000],
            dayCompare: { startToday: start, endToday: now.getTime(), startLast: start - 86_400_000, endLast: start },
          },
        }),
      ),
    );
    expect(status).toBe(200);
    const data = body.data as { rows: unknown[]; kpis: Record<string, unknown> };
    expect(keysDeep(data.rows).has("costPriceAtSale")).toBe(sees);
    // profit = 200 − 2 × 60. Unit money: needs view_cost AND view_profit.
    expect(data.kpis.profit).toBe(sees ? 80 : null);
    expect(data.kpis.revenue).toBe(200);
  });
});

describe("SEC-09 writes without view_cost never wipe or set cost", () => {
  it("supervisor PATCH with costPrice:null keeps the stored cost", async () => {
    as("supervisor");
    const r = await productIdRoute.PATCH(
      req(`/api/products/${productId}`, { method: "PATCH", body: { price: 110, costPrice: null } }),
      { params: Promise.resolve({ id: productId }) },
    );
    expect(r.status).toBe(200);
    const [row] = await withTenant(T.tenantId, (tx) =>
      tx.select().from(products).where(eq(products.id, productId)),
    );
    expect(row!.price).toBe("110.00");
    expect(Number(row!.costPrice)).toBe(60);
    // …and the response to the next read still carries no cost.
    const list = await json(productsRoute.GET(req("/api/products")));
    expect(keysDeep(list.body).has("costPrice")).toBe(false);
  });

  it("supervisor bulk cost write → 403 COST_FORBIDDEN; owner may", async () => {
    as("supervisor");
    const denied = await productsBulkRoute.PATCH(
      req("/api/products/bulk", { method: "PATCH", body: { ids: [productId], patch: { costPrice: 1 } } }),
    );
    expect(denied.status).toBe(403);
    as("owner");
    const ok = await productIdRoute.PATCH(
      req(`/api/products/${productId}`, { method: "PATCH", body: { price: 100, costPrice: 60 } }),
      { params: Promise.resolve({ id: productId }) },
    );
    expect(ok.status).toBe(200);
    const [row] = await withTenant(T.tenantId, (tx) =>
      tx.select().from(products).where(eq(products.id, productId)),
    );
    expect(Number(row!.costPrice)).toBe(60);
  });
});

// ── SEC-08: weekly / monthly reports ────────────────────────────────────────

describe("SEC-08 /api/reports/{daily,weekly,monthly}", () => {
  const today = `${month}-${String(now.getDate()).padStart(2, "0")}`;
  const routes = [
    () => monthly.GET(req(`/api/reports/monthly?period=${month}`)),
    () => weekly.GET(req(`/api/reports/weekly?period=${isoWeek(now)}`)),
    () => daily.GET(req(`/api/reports/daily?period=${today}`)),
  ];

  it("cashier (no view_insights) → 403 on both", async () => {
    as("cashier");
    for (const r of routes) expect((await r()).status).toBe(403);
  });

  it("supervisor (view_insights, no view_profit) → 200 with profit and COGS nulled", async () => {
    as("supervisor");
    for (const r of routes) {
      const { status, body } = await json(r());
      expect(status).toBe(200);
      const m = (body.overview as { metrics: Record<string, unknown> }).metrics;
      expect(m.grossProfit).toBeNull();
      expect(m.netProfit).toBeNull();
      expect(m.totalCostOfGoods).toBeNull();
      expect(typeof m.totalRevenue).toBe("number");
      expect(body.seesProfit).toBe(false);
    }
  });

  it.each(["owner", "admin"] as Role[])("%s → full profit", async (role) => {
    as(role);
    const { status, body } = await json(routes[0]!());
    expect(status).toBe(200);
    const m = (body.overview as { metrics: Record<string, number> }).metrics;
    expect(m.totalRevenue).toBe(200);
    expect(m.totalCostOfGoods).toBe(120);
    expect(m.grossProfit).toBe(80);
  });

  it("daily: a malformed or impossible day is a 400, today's window holds the sale", async () => {
    as("owner");
    expect((await daily.GET(req("/api/reports/daily?period=2026-02-30"))).status).toBe(400);
    expect((await daily.GET(req("/api/reports/daily?period=2026-W49"))).status).toBe(400);
    expect((await daily.GET(req("/api/reports/daily"))).status).toBe(400);
    const { status, body } = await json(routes[2]!());
    expect(status).toBe(200);
    expect(body.kind).toBe("daily");
    expect(body.period).toBe(today);
    expect((body.overview as { metrics: Record<string, number> }).metrics.totalRevenue).toBe(200);
  });
});

// ── SEC-10: insights + financials profit split ──────────────────────────────

describe("SEC-10 view_profit split", () => {
  it("insights overview: supervisor nulled, owner/admin full", async () => {
    as("supervisor");
    let r = await json(insightsOverview.GET(req("/api/insights/overview")));
    expect(r.status).toBe(200);
    let m = r.body.metrics as Record<string, unknown>;
    expect(m.netProfit).toBeNull();
    expect(m.grossProfit).toBeNull();
    expect(m.totalCostOfGoods).toBeNull();
    expect(r.body.seesProfit).toBe(false);

    for (const role of ["owner", "admin"] as Role[]) {
      as(role);
      r = await json(insightsOverview.GET(req("/api/insights/overview")));
      m = r.body.metrics as Record<string, unknown>;
      expect(m.grossProfit).toBe(80);
    }
  });

  it("insights deep product drill-down is unit money: needs view_cost AND view_profit", async () => {
    const path = `/api/insights/deep?report=product&productId=${productId}`;
    for (const [role, sees] of [
      ["supervisor", false],
      ["admin", false], // view_profit but no view_cost
      ["costViewer", true],
      ["owner", true],
    ] as Array<[Role, boolean]>) {
      as(role);
      const { status, body } = await json(insightsDeep.GET(req(path)));
      expect(status).toBe(200);
      const totals = body.totals as Record<string, unknown>;
      expect(totals.revenue).toBe(200);
      if (sees) {
        expect(totals.cost).toBe(120);
        expect(totals.grossProfit).toBe(80);
      } else {
        expect(totals.cost).toBeNull();
        expect(totals.grossProfit).toBeNull();
        expect(totals.margin).toBeNull();
      }
    }
  });

  it("insights deep brands (aggregate): supervisor nulled", async () => {
    as("supervisor");
    const { body } = await json(insightsDeep.GET(req("/api/insights/deep?report=brands")));
    const totals = body.totals as Record<string, unknown>;
    expect(totals.grossProfit).toBeNull();
    expect(totals.cost).toBeNull();
    expect(totals.margin).toBeNull();
    for (const row of (body.rows as Array<Record<string, unknown>>) ?? []) {
      expect(row.grossProfit).toBeNull();
      expect(row.cost).toBeNull();
    }
  });

  it("financials overview / pnl / trends / categories: view_financials without view_profit → nulled (incl. COGS)", async () => {
    as("financeOnly");
    const o = await json(finOverview.GET(req("/api/financials/overview?preset=this_month")));
    expect(o.status).toBe(200);
    const d = o.body.data as Record<string, unknown>;
    for (const k of ["cogs", "grossProfit", "grossMargin", "operatingProfit", "netProfit", "netMargin"]) {
      expect(d[k], k).toBeNull();
    }
    expect(d.netSales).toBe(200);
    expect(o.body.seesProfit).toBe(false);

    const p = await json(finPnl.GET(req("/api/financials/pnl?preset=this_month")));
    expect((p.body.data as Record<string, unknown>).cogs).toBeNull();
    expect((p.body.data as Record<string, unknown>).netProfit).toBeNull();

    const tr = await json(finTrends.GET(req("/api/financials/trends?preset=this_month")));
    for (const pt of tr.body.data as Array<Record<string, unknown>>) {
      expect(pt.netProfit).toBeNull();
      expect(pt.cogs).toBeNull();
    }

    const c = await json(finCategories.GET(req("/api/financials/profitability/categories?preset=this_month&sort=margin")));
    for (const row of c.body.data as Array<Record<string, unknown>>) {
      expect(row.grossProfit).toBeNull();
      expect(row.margin).toBeNull();
    }
  });

  it("financials overview: owner and admin see the exact figures", async () => {
    for (const role of ["owner", "admin"] as Role[]) {
      as(role);
      const o = await json(finOverview.GET(req("/api/financials/overview?preset=this_month")));
      const d = o.body.data as Record<string, unknown>;
      expect(d.cogs).toBe(120);
      expect(d.grossProfit).toBe(80);
      expect(o.body.seesProfit).toBe(true);
    }
  });

  it("product profitability is per product: admin (no view_cost) nulled, owner full", async () => {
    as("admin");
    let r = await json(finProducts.GET(req("/api/financials/profitability/products?preset=this_month")));
    let row = (r.body.data as Array<Record<string, unknown>>).find((x) => x.productId === productId)!;
    expect(row.revenue).toBe(200);
    expect(row.cogs).toBeNull();
    expect(row.grossProfit).toBeNull();
    expect(row.margin).toBeNull();
    expect(r.body.seesProfit).toBe(false);

    as("owner");
    r = await json(finProducts.GET(req("/api/financials/profitability/products?preset=this_month")));
    row = (r.body.data as Array<Record<string, unknown>>).find((x) => x.productId === productId)!;
    expect(row.cogs).toBe(120);
    expect(row.grossProfit).toBe(80);
  });

  it("financials routes still 403 without view_financials", async () => {
    as("supervisor");
    expect((await finOverview.GET(req("/api/financials/overview"))).status).toBe(403);
  });
});
