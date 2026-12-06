/**
 * Runtime PoC follow-up (second review): a malformed id or receipt body on
 * these routes reached Postgres / the PDF renderer and came back as a 500
 * with an empty body. Each is now a 400 under the shared validation contract
 * and never reaches the repo. No DB needed — the repo calls are spies.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ctx = {
  userId: "22222222-2222-4222-8222-222222222222",
  tenantId: "11111111-1111-4111-8111-111111111111",
  role: "owner",
  permissions: [],
  branchId: "33333333-3333-4333-8333-333333333333",
};
vi.mock("@/lib/api/auth-helpers", () => ({
  requireTenant: vi.fn(async () => ({ ok: true, ctx })),
  requirePermissionWithBranch: vi.fn(async () => ({ ok: true, ctx })),
}));
const repo = vi.hoisted(() => ({
  listProductHistory: vi.fn(async () => []),
  adjustProductQuantity: vi.fn(async () => 1),
  getGreenApiCredentials: vi.fn(async () => ({ enabled: false })),
  sendOutboundDocument: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/repo/catalog", () => ({
  listProductHistory: repo.listProductHistory,
  adjustProductQuantity: repo.adjustProductQuantity,
}));
vi.mock("@/lib/repo/settings", () => ({ getGreenApiCredentials: repo.getGreenApiCredentials }));
vi.mock("@/lib/whatsapp/outbound-sender", () => ({ sendOutboundDocument: repo.sendOutboundDocument }));
vi.mock("@/lib/ratelimit", () => ({ rateLimit: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/repo/activity", () => ({ logActivity: vi.fn() }));

import { GET as historyGET } from "@/app/api/products/[id]/history/route";
import { POST as adjustPOST } from "@/app/api/products/[id]/adjust/route";
import { POST as sendPdfPOST } from "@/app/api/whatsapp/send-pdf/route";

const p = (id: string) => ({ params: Promise.resolve({ id }) });
const json = (url: string, body: unknown) =>
  new NextRequest(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

beforeEach(() => vi.clearAllMocks());

describe("malformed ids → 400, never the repo", () => {
  it("GET /api/products/not-a-uuid/history", async () => {
    const res = await historyGET(new NextRequest("http://localhost/api/products/not-a-uuid/history"), p("not-a-uuid"));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "VALIDATION_ERROR", fields: [{ path: "id", code: "INVALID_VALUE" }] });
    expect(repo.listProductHistory).not.toHaveBeenCalled();
  });

  it("POST /api/products/not-a-uuid/adjust", async () => {
    const res = await adjustPOST(json("http://localhost/api/products/x/adjust", { delta: 1 }), p("x"));
    expect(res.status).toBe(400);
    expect(repo.adjustProductQuantity).not.toHaveBeenCalled();
  });

  it("a valid uuid still reaches the repo", async () => {
    const id = "44444444-4444-4444-8444-444444444444";
    const res = await historyGET(new NextRequest(`http://localhost/api/products/${id}/history`), p(id));
    expect(res.status).toBe(200);
    expect(repo.listProductHistory).toHaveBeenCalledWith(ctx.tenantId, id);
  });
});

describe("POST /api/whatsapp/send-pdf malformed receipt → 400", () => {
  const good = {
    invoiceId: "INV-1",
    saleDate: new Date().toISOString(),
    lines: [{ productName: "x", quantity: 1, pricePerUnit: 10, subtotal: 10, lineDiscountAmount: 0 }],
    cartSubtotal: 10,
    orderDiscountAmount: 0,
    totalPrice: 10,
    shopName: "S",
    shopPhone: "0100",
  };
  for (const [label, invoice] of [
    ["invoice id is an object", { ...good, invoiceId: { a: 1 } }],
    ["no lines", { ...good, lines: [] }],
    ["total is text", { ...good, totalPrice: "ten" }],
    ["a string instead of an invoice", "INV-1"],
  ] as const) {
    it(label, async () => {
      const res = await sendPdfPOST(json("http://localhost/api/whatsapp/send-pdf", { phone: "01001234567", invoice }));
      expect(res.status).toBe(400);
      expect(repo.getGreenApiCredentials).not.toHaveBeenCalled();
    });
  }
  it("a well-formed receipt passes validation (then stops at the unconfigured provider, 409)", async () => {
    const res = await sendPdfPOST(json("http://localhost/api/whatsapp/send-pdf", { phone: "01001234567", invoice: good }));
    expect(res.status).toBe(409);
  });
});
