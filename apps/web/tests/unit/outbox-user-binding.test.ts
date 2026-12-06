/**
 * L-D1 — the cart route checks X-Outbox-User against the session user.
 * A mismatch (account switched mid-drain) is 401 OUTBOX_USER_MISMATCH, which
 * the web outbox classifies as "session": the row is held (pending, attempt
 * not counted) until its own user signs back in. All collaborators faked.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const TENANT = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const OTHER = "55555555-5555-4555-8555-555555555555";
const BRANCH = "33333333-3333-4333-8333-333333333333";
const PRODUCT = "44444444-4444-4444-8444-444444444444";

vi.mock("@/lib/api/auth-helpers", () => ({
  requirePermissionWithBranch: vi.fn(async () => ({
    ok: true,
    ctx: {
      userId: USER, tenantId: TENANT, role: "owner", permissions: ["record_sales"],
      branchId: BRANCH, branchName: "Main", isPrimaryBranch: true, allowedBranchIds: [BRANCH],
    },
  })),
  requireTenantWithBranch: vi.fn(),
}));
vi.mock("@/lib/api/tenant-rate-limit", () => ({ checkTenantRateLimit: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/repo/activity", () => ({ logActivity: vi.fn() }));
vi.mock("@/lib/api/idempotency", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api/idempotency")>("@/lib/api/idempotency");
  return {
    ...actual,
    getCachedResponse: vi.fn(async () => null),
    lookupIdempotent: vi.fn(async () => actual.classifyLookup(null, "x")),
    rememberResponse: vi.fn(async () => {}),
  };
});
vi.mock("@/lib/repo/operations", () => ({
  findCartSaleByIdempotencyKey: vi.fn(async () => null),
  recordCartSale: vi.fn(async (_t: string, lines: Array<{ quantity: number; pricePerUnit: number }>) => ({
    oversold: [], invoiceId: "INV-1", saleIds: ["s1"],
    lines: lines.map((l) => ({ productName: "T", quantity: l.quantity, pricePerUnit: l.pricePerUnit, lineTotal: l.quantity * l.pricePerUnit })),
    total: 10, paymentMethod: "cash", customerName: null, customerPhone: null, note: null,
  })),
}));

import { POST } from "@/app/api/sales/cart/route";
import { recordCartSale } from "@/lib/repo/operations";
import { classifyResponse } from "@/lib/offline/outbox-core";

function post(headers: Record<string, string>) {
  return new NextRequest("http://localhost/api/sales/cart", {
    method: "POST",
    headers: { "content-type": "application/json", "Idempotency-Key": "INV-OUTBOX-USER-0001", ...headers },
    body: JSON.stringify({ lines: [{ productId: PRODUCT, quantity: 1, pricePerUnit: 10 }], options: { paymentMethod: "cash" } }),
  });
}

beforeEach(() => {
  vi.mocked(recordCartSale).mockClear();
});

describe("L-D1 X-Outbox-User", () => {
  it("a replay bound to another user is refused 401 OUTBOX_USER_MISMATCH and never booked", async () => {
    const res = await POST(post({ "X-Outbox-Replay": "1", "X-Outbox-User": OTHER, "X-Outbox-Branch": BRANCH }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "OUTBOX_USER_MISMATCH" });
    expect(recordCartSale).not.toHaveBeenCalled();
  });

  it("the outbox holds such a row (401 → session, code kept)", () => {
    const o = classifyResponse(401, { error: "OUTBOX_USER_MISMATCH" }, null, Date.now());
    expect(o).toMatchObject({ kind: "session", code: "OUTBOX_USER_MISMATCH" });
  });

  it("the row's own user, an empty header (legacy) and no header (mobile) go through", async () => {
    for (const h of [{ "X-Outbox-User": USER }, { "X-Outbox-User": "" }, {}] as Array<Record<string, string>>) {
      const res = await POST(post({ "X-Outbox-Replay": "1", ...h }));
      expect(res.status).toBe(201);
    }
    expect(recordCartSale).toHaveBeenCalledTimes(3);
  });
});
