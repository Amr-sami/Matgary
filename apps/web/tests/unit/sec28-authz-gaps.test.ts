/**
 * SEC-28 small authorization gaps (route level, collaborators faked):
 *   - A2-12 product images need a session of the owning tenant;
 *   - A1-07 customer reads need view_customers (POS gets suggestions + wallet
 *     with record_sales only); billing history is owner-only;
 *   - A1-04 payroll gross / export need manage_payroll;
 *   - A2-13 tenant-wide notification overrides / report schedule need
 *     manage_digest_settings (not view_settings);
 *   - A1-09 /api/ai/metrics is no longer served to tenants;
 *   - CSV formula injection is neutralised by the shared encoder.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const C = vi.hoisted(() => ({
  T: "11111111-1111-4111-8111-111111111111",
  OTHER: "99999999-9999-4999-8999-999999999999",
  ctx: {} as Record<string, unknown>,
}));
const principal = (role: string, permissions: string[]) => ({
  userId: "22222222-2222-4222-8222-222222222222",
  tenantId: C.T,
  branchId: "33333333-3333-4333-8333-333333333333",
  role,
  permissions,
  walls: [],
  allowedBranchIds: [],
});

vi.mock("@/lib/api/auth-helpers", async () => {
  const { can } = await import("@/lib/permissions");
  const { NextResponse } = await import("next/server");
  const ok = async () => ({ ok: true, ctx: C.ctx });
  return {
    requireTenant: vi.fn(ok),
    requireTenantWithBranch: vi.fn(ok),
    requirePermission: vi.fn(async (p: string) =>
      can(C.ctx as never, p as never)
        ? { ok: true, ctx: C.ctx }
        : { ok: false, response: NextResponse.json({ error: "Forbidden" }, { status: 403 }) },
    ),
  };
});
vi.mock("@/lib/api/branch-context", () => ({
  resolveBranchFilter: vi.fn(async () => ({ ok: true, branchId: null })),
}));
vi.mock("@/lib/repo/customer-records", () => ({
  getCustomerSummaries: vi.fn(async () => ({
    customers: [{ name: "Big Spender", lifetimeValue: 99999 }],
    suggestions: [{ name: "Ali", phone: "+201000000001", invoiceCount: 3, lifetimeValue: 99999 }],
    salesWithCustomer: 5,
    totalActiveSales: 9,
    latestSale: { id: "x" },
  })),
  getCustomerLines: vi.fn(async () => []),
  getCustomerPageData: vi.fn(async () => ({})),
}));
vi.mock("@/lib/repo/customers", () => ({ getCustomerLedger: vi.fn(async () => ({ phone: "x" })) }));
vi.mock("@/lib/repo/loyalty", () => ({ getWallet: vi.fn(async () => ({ points: 1, credit: 0, events: [] })) }));
vi.mock("@/lib/repo/subscriptions", () => ({
  ensureSubscription: vi.fn(async () => ({ status: "active", plan: "m1" })),
  listPaymentAttempts: vi.fn(async () => [
    { id: "p1", paymobOrderId: "o", amountEgp: 100, status: "settled", failureReason: null, attemptedAt: new Date(), settledAt: null },
  ]),
}));
vi.mock("@/lib/payments/paymob", () => ({ isPaymobConfigured: () => false }));
vi.mock("@/lib/payments/easykash", () => ({ isEasyKashConfigured: () => false }));
vi.mock("@/lib/repo/payroll", () => ({ computePeriodGross: vi.fn(async () => ({ grossAmount: 1 })) }));
vi.mock("@/lib/repo/team", () => ({ listTeamMembers: vi.fn(async () => []) }));
vi.mock("@/lib/repo/activity", () => ({ logActivity: vi.fn() }));

import { GET as productImage } from "@/app/api/uploads/product-image/[...path]/route";
import { GET as records } from "@/app/api/customers/records/route";
import { GET as byPhone } from "@/app/api/customers/by-phone/[phone]/route";
import { GET as wallet } from "@/app/api/customers/by-phone/[phone]/wallet/route";
import { GET as billingMe } from "@/app/api/billing/me/route";
import { GET as payrollOne } from "@/app/api/attendance/payroll/[employeeId]/route";
import { GET as payrollExport } from "@/app/api/attendance/payroll/export/route";
import { PATCH as reportsPatch } from "@/app/api/settings/notifications/reports/route";
import { GET as aiMetrics } from "@/app/api/ai/metrics/route";
import { csvCell } from "@/lib/csv-cell";

const req = (url: string) => new NextRequest(`http://localhost${url}`);

beforeEach(() => {
  C.ctx = principal("owner", []);
});

describe("A2-12 product images", () => {
  it("another tenant's image path is a 404 for a signed-in caller", async () => {
    const res = await productImage(req("/x"), {
      params: Promise.resolve({ path: [C.OTHER, "products", "abc.png"] }),
    });
    expect(res.status).toBe(404);
  });

  it("requires a session (requireTenant's refusal is returned as-is)", async () => {
    const helpers = await import("@/lib/api/auth-helpers");
    const { NextResponse } = await import("next/server");
    vi.mocked(helpers.requireTenant).mockResolvedValueOnce({
      ok: false,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    } as never);
    const res = await productImage(req("/x"), {
      params: Promise.resolve({ path: [C.T, "products", "abc.png"] }),
    });
    expect(res.status).toBe(401);
  });
});

describe("A1-07 customers + billing", () => {
  it("record_sales-only gets suggestions (no aggregates / lifetime value); no ?key=", async () => {
    C.ctx = principal("staff", ["record_sales"]);
    const res = await records(req("/api/customers/records?view=summary"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.customers).toEqual([]);
    expect(body.data.suggestions).toEqual([{ name: "Ali", phone: "+201000000001", invoiceCount: 3 }]);
    expect(JSON.stringify(body)).not.toContain("99999");
    expect((await records(req("/api/customers/records?key=abc"))).status).toBe(403);
    expect((await records(req("/api/customers/records"))).status).toBe(403);
  });

  it("view_customers sees the full summary; neither permission is 403", async () => {
    C.ctx = principal("staff", ["view_customers"]);
    expect((await (await records(req("/api/customers/records?view=summary"))).json()).data.customers).toHaveLength(1);
    C.ctx = principal("staff", ["view_inventory"]);
    expect((await records(req("/api/customers/records?view=summary"))).status).toBe(403);
  });

  it("ledger needs view_customers; wallet also admits record_sales (POS loyalty)", async () => {
    const p = { params: Promise.resolve({ phone: "01000000001" }) };
    C.ctx = principal("staff", ["record_sales"]);
    expect((await byPhone(req("/x"), p)).status).toBe(403);
    expect((await wallet(req("/x"), { params: Promise.resolve({ phone: "01000000001" }) })).status).toBe(200);
    C.ctx = principal("staff", ["view_inventory"]);
    expect((await wallet(req("/x"), { params: Promise.resolve({ phone: "01000000001" }) })).status).toBe(403);
  });

  it("billing history is owner-only", async () => {
    C.ctx = principal("staff", ["record_sales"]);
    expect((await (await billingMe()).json()).history).toEqual([]);
    C.ctx = principal("owner", []);
    expect((await (await billingMe()).json()).history).toHaveLength(1);
  });
});

describe("A1-04 payroll needs manage_payroll", () => {
  it("manage_team alone is refused; manage_payroll passes", async () => {
    C.ctx = principal("staff", ["manage_team"]);
    expect((await payrollExport(req("/x"))).status).toBe(403);
    expect((await payrollOne(req("/x"), { params: Promise.resolve({ employeeId: "e" }) })).status).toBe(403);
    C.ctx = principal("staff", ["manage_payroll"]);
    expect((await payrollExport(req("/x"))).status).toBe(200);
  });
});

describe("A2-13 tenant-wide report schedule", () => {
  it("view_settings no longer writes it", async () => {
    C.ctx = principal("staff", ["view_settings"]);
    const res = await reportsPatch(new Request("http://localhost/x", { method: "PATCH", body: "{}" }));
    expect(res.status).toBe(403);
  });
});

describe("A1-09 AI metrics", () => {
  it("the tenant endpoint no longer serves process-wide counters", async () => {
    const res = await aiMetrics();
    expect(res.status).toBe(404);
  });
});

describe("CSV formula injection", () => {
  it.each([
    ['=HYPERLINK("http://x","y")', `"'=HYPERLINK(""http://x"",""y"")"`],
    ["+cmd", "'+cmd"],
    ["-2+3", "'-2+3"],
    ["@SUM(A1)", "'@SUM(A1)"],
    ["\tTAB", "'\tTAB"],
    ["\r=x", `"'\r=x"`],
    ["-12.5", "-12.5"],
    ["محمد", "محمد"],
  ])("%j → %j", (input, out) => expect(csvCell(input)).toBe(out));

  it("numbers stay numeric", () => {
    expect(csvCell(-5)).toBe("-5");
    expect(csvCell(null)).toBe("");
  });
});
