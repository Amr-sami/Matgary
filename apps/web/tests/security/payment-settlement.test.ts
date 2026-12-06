/**
 * SEC-16 / SEC-17 — provider callbacks settle only against the payment
 * attempt WE registered at checkout (tenant, plan, amount, currency come
 * from that row), a transaction id settles once, and concurrent callbacks
 * cannot double-credit a paid period.
 *
 * Payments are not live: every payload here is synthetic and signed with a
 * throwaway test secret set only in this process. No provider is called.
 * Real DB (skipped unless DATABASE_URL names a "test" database).
 */
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ bustUserContextCache: async () => {} }));

const TEST_SECRET = "test-only-paymob-secret";
process.env.PAYMOB_API_KEY = "test-only";
process.env.PAYMOB_HMAC_SECRET = TEST_SECRET;
process.env.PAYMOB_INTEGRATION_ID = "1";
process.env.PAYMOB_IFRAME_ID = "1";
process.env.EASYKASH_HMAC_SECRET = "test-only-easykash-secret";

const { db, withTenant } = await import("@/lib/db");
const { branches, paymentAttempts, subscriptions, tenantMembers, tenants, users } = await import("@/lib/db/schema");
const { ensureSubscription, recordPendingAttempt, settleAttempt } = await import("@/lib/repo/subscriptions");
const { verifyPaymobHmac } = await import("@/lib/payments/paymob");
const { processEasyKashPayment } = await import("@/lib/payments/easykash-settle");
const webhook = await import("@/app/api/billing/paymob/webhook/route");

const hasTestDb = /test/i.test(process.env.DATABASE_URL ?? "");
const tag = () => Math.random().toString(36).slice(2, 8);

async function makeShop(name: string) {
  const s = await db.transaction(async (tx) => {
    const [u] = await tx.insert(users).values({ email: `pay-${tag()}-${Date.now()}@sec.test`, passwordHash: "x" }).returning({ id: users.id });
    const [t] = await tx.insert(tenants).values({ name, slug: `pay-${tag()}` }).returning({ id: tenants.id });
    await tx.execute(sql`select set_config('app.tenant_id', ${t.id}, true)`);
    await tx.insert(branches).values({ tenantId: t.id, slug: "main", name, isPrimary: true });
    await tx.insert(tenantMembers).values({ tenantId: t.id, userId: u.id, role: "owner" });
    return { tenantId: t.id };
  });
  await ensureSubscription(s.tenantId);
  return s;
}

const HMAC_FIELDS = [
  "amount_cents", "created_at", "currency", "error_occured", "has_parent_transaction", "id",
  "integration_id", "is_3d_secure", "is_auth", "is_capture", "is_refunded", "is_standalone_payment",
  "is_voided", "order.id", "owner", "pending", "source_data.pan", "source_data.sub_type", "source_data.type", "success",
];
function get(o: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((c, k) => (c && typeof c === "object" ? (c as Record<string, unknown>)[k] : undefined), o);
}
function sign(obj: Record<string, unknown>): string {
  const s = HMAC_FIELDS.map((f) => { const v = get(obj, f); return v == null ? "" : String(v); }).join("");
  return createHmac("sha512", TEST_SECRET).update(s).digest("hex");
}
function txn(over: { id: number; orderId: string; merchant: string; cents: number; success?: boolean; currency?: string }) {
  return {
    amount_cents: over.cents, created_at: "2026-12-01T00:00:00", currency: over.currency ?? "EGP", error_occured: false,
    has_parent_transaction: false, id: over.id, integration_id: 1, is_3d_secure: false, is_auth: false, is_capture: false,
    is_refunded: false, is_standalone_payment: true, is_voided: false,
    order: { id: over.orderId, merchant_order_id: over.merchant }, owner: 1, pending: false,
    source_data: { pan: "1234", sub_type: "MasterCard", type: "card" }, success: over.success ?? true,
  };
}
async function post(obj: Record<string, unknown>, hmac = sign(obj)) {
  const req = new NextRequest(`http://localhost/api/billing/paymob/webhook?hmac=${hmac}`, {
    method: "POST",
    body: JSON.stringify({ obj }),
    headers: { "content-type": "application/json" },
  });
  return webhook.POST(req);
}
async function sub(tenantId: string) {
  const [s] = await withTenant(tenantId, (tx) => tx.select().from(subscriptions).where(eq(subscriptions.tenantId, tenantId)));
  return s!;
}
async function attempts(tenantId: string, order: string) {
  return withTenant(tenantId, (tx) =>
    tx.select().from(paymentAttempts).where(and(eq(paymentAttempts.tenantId, tenantId), eq(paymentAttempts.paymobOrderId, order))),
  );
}
const MONTH_MS = 27 * 86_400_000; // a 1-month period is at least 28 days

let A: { tenantId: string };
let B: { tenantId: string };
let n = 900_000 + Math.floor(Math.random() * 90_000);
const nextId = () => ++n;

beforeAll(async () => {
  if (!hasTestDb) return;
  A = await makeShop("Pay A");
  B = await makeShop("Pay B");
});

describe.skipIf(!hasTestDb)("SEC-16 Paymob binding", () => {
  let orderA: string;
  beforeEach(async () => {
    orderA = `po-${tag()}`;
    await recordPendingAttempt({ tenantId: A.tenantId, paymobOrderId: orderA, amountEgp: 845, planKey: "m1", provider: "paymob" });
  });

  it("rejects a bad or malformed signature (401) and changes nothing", async () => {
    const obj = txn({ id: nextId(), orderId: orderA, merchant: `${A.tenantId}:m1:1`, cents: 84500 });
    expect((await post(obj, "0".repeat(128))).status).toBe(401);
    expect((await post(obj, "zz")).status).toBe(401);
    expect(verifyPaymobHmac(obj, sign(obj))).toBe(true);
    expect((await attempts(A.tenantId, orderA))[0]!.status).toBe("pending");
  });

  it("a signed payment for A replayed with merchant_order_id pointing at B never touches B", async () => {
    const before = await sub(B.tenantId);
    const obj = txn({ id: nextId(), orderId: orderA, merchant: `${B.tenantId}:lifetime:1`, cents: 84500 });
    const res = await post(obj);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, ignored: true });
    const after = await sub(B.tenantId);
    expect(after.status).toBe(before.status);
    expect(after.plan).toBe(before.plan);
    expect(after.currentPeriodEndsAt?.getTime() ?? null).toBe(before.currentPeriodEndsAt?.getTime() ?? null);
    expect(await attempts(B.tenantId, orderA)).toEqual([]); // no settled row minted for B
  });

  it("an order we never registered is ignored and creates no row", async () => {
    const order = `po-unknown-${tag()}`;
    const res = await post(txn({ id: nextId(), orderId: order, merchant: `${A.tenantId}:m1:1`, cents: 84500 }));
    expect(await res.json()).toEqual({ ok: true, ignored: true });
    expect(await attempts(A.tenantId, order)).toEqual([]);
  });

  it("a payment below the registered amount, or in another currency, does not activate", async () => {
    const before = await sub(A.tenantId);
    await post(txn({ id: nextId(), orderId: orderA, merchant: `${A.tenantId}:m1:1`, cents: 100 }));
    await post(txn({ id: nextId(), orderId: orderA, merchant: `${A.tenantId}:m1:1`, cents: 84500, currency: "USD" }));
    // The callback's plan claim must match the attempt's plan too.
    await post(txn({ id: nextId(), orderId: orderA, merchant: `${A.tenantId}:lifetime:1`, cents: 84500 }));
    expect((await attempts(A.tenantId, orderA)).map((a) => a.status)).toEqual(["pending"]);
    expect((await sub(A.tenantId)).status).toBe(before.status);
  });

  it("a valid payment activates A's registered plan once; replaying it is a no-op", async () => {
    const before = await sub(A.tenantId);
    const obj = txn({ id: nextId(), orderId: orderA, merchant: `${A.tenantId}:m1:1`, cents: 84500 });
    expect(await (await post(obj)).json()).toEqual({ ok: true });
    const once = await sub(A.tenantId);
    expect(once.status).toBe("active");
    expect(once.plan).toBe("m1");
    expect(once.amountEgp).toBe("845");
    const start = before.status === "trialing" && before.trialEndsAt > new Date() ? before.trialEndsAt : new Date();
    expect(once.currentPeriodEndsAt!.getTime() - start.getTime()).toBeGreaterThan(MONTH_MS);
    expect(await (await post(obj)).json()).toEqual({ ok: true, ignored: true });
    expect((await sub(A.tenantId)).currentPeriodEndsAt!.getTime()).toBe(once.currentPeriodEndsAt!.getTime());
  });

  it("a signed FAILED transaction cannot push another (active) tenant to past_due", async () => {
    // Make B active via its own order first.
    const orderB = `po-${tag()}`;
    await recordPendingAttempt({ tenantId: B.tenantId, paymobOrderId: orderB, amountEgp: 845, planKey: "m1", provider: "paymob" });
    await post(txn({ id: nextId(), orderId: orderB, merchant: `${B.tenantId}:m1:1`, cents: 84500 }));
    expect((await sub(B.tenantId)).status).toBe("active");
    const failed = txn({ id: nextId(), orderId: orderA, merchant: `${B.tenantId}:m1:1`, cents: 84500, success: false });
    await post(failed);
    expect((await sub(B.tenantId)).status).toBe("active");
  });

  it("refund / void / pending callbacks are acknowledged and change nothing", async () => {
    const before = await sub(A.tenantId);
    for (const flag of ["is_refunded", "is_voided", "pending"] as const) {
      const obj = { ...txn({ id: nextId(), orderId: orderA, merchant: `${A.tenantId}:m1:1`, cents: 84500 }), [flag]: true };
      expect(await (await post(obj)).json()).toEqual({ ok: true, ignored: true });
    }
    expect((await attempts(A.tenantId, orderA)).map((a) => a.status)).toEqual(["pending"]);
    expect((await sub(A.tenantId)).currentPeriodEndsAt?.getTime() ?? null).toBe(before.currentPeriodEndsAt?.getTime() ?? null);
  });
});

describe.skipIf(!hasTestDb)("SEC-17 settle once under concurrency", () => {
  it("the transaction-id index is genuinely UNIQUE", async () => {
    const txnId = `dup-${tag()}`;
    const order = `po-${tag()}`;
    await recordPendingAttempt({ tenantId: A.tenantId, paymobOrderId: order, amountEgp: 845, planKey: "m1", provider: "paymob" });
    await withTenant(A.tenantId, (tx) => tx.update(paymentAttempts).set({ paymobTransactionId: txnId }).where(eq(paymentAttempts.paymobOrderId, order)));
    await expect(
      withTenant(B.tenantId, (tx) =>
        tx.insert(paymentAttempts).values({ tenantId: B.tenantId, paymobOrderId: `x-${tag()}`, paymobTransactionId: txnId, amountEgp: "1", status: "failed" }),
      ),
    ).rejects.toThrow();
  });

  it("10 concurrent deliveries of one payment extend the period exactly once", async () => {
    const C = await makeShop("Pay C");
    const order = `po-${tag()}`;
    await recordPendingAttempt({ tenantId: C.tenantId, paymobOrderId: order, amountEgp: 845, planKey: "m1", provider: "paymob" });
    const before = await sub(C.tenantId);
    const run = (i: number) =>
      settleAttempt({
        tenantId: C.tenantId, paymobOrderId: order, paymobTransactionId: `easykash:same-ref`.replace("same-ref", `${order}-${i % 2}`),
        paidAmountEgp: 845, amountRule: "at_least", success: true, rawPayload: {},
      });
    const out = await Promise.all(Array.from({ length: 10 }, (_, i) => run(i)));
    expect(out.filter((o) => o.kind === "settled")).toHaveLength(1);
    expect(out.filter((o) => o.kind !== "settled").every((o) => o.kind === "duplicate")).toBe(true);
    const after = await sub(C.tenantId);
    const start = before.trialEndsAt > new Date() ? before.trialEndsAt : new Date();
    const extendedBy = after.currentPeriodEndsAt!.getTime() - start.getTime();
    expect(extendedBy).toBeGreaterThan(MONTH_MS);
    expect(extendedBy).toBeLessThan(32 * 86_400_000); // one month, not two
    const rows = await attempts(C.tenantId, order);
    expect(rows.filter((r) => r.status === "succeeded")).toHaveLength(1);
  });

  it("EasyKash callback + confirm racing on one reference settle once", async () => {
    const D = await makeShop("Pay D");
    const ref = `${D.tenantId}_m1_${Date.now()}`;
    await recordPendingAttempt({ tenantId: D.tenantId, paymobOrderId: ref, amountEgp: 845, planKey: "m1", provider: "easykash" });
    const before = await sub(D.tenantId);
    const payload = { ProductCode: "P", Amount: "845", ProductType: "Direct", PaymentMethod: "Card", status: "PAID", easykashRef: `ek-${tag()}`, customerReference: ref } as Record<string, string>;
    payload.signatureHash = createHmac("sha512", process.env.EASYKASH_HMAC_SECRET!)
      .update([payload.ProductCode, payload.Amount, payload.ProductType, payload.PaymentMethod, payload.status, payload.easykashRef, payload.customerReference].join(""))
      .digest("hex");
    const out = await Promise.all(Array.from({ length: 8 }, () => processEasyKashPayment(payload)));
    expect(out.filter((o) => o.kind === "activated")).toHaveLength(1);
    const after = await sub(D.tenantId);
    const start = before.trialEndsAt > new Date() ? before.trialEndsAt : new Date();
    expect(after.currentPeriodEndsAt!.getTime() - start.getTime()).toBeLessThan(32 * 86_400_000);
  });

  it("an EasyKash reference naming a tenant with no such attempt activates nothing", async () => {
    const E = await makeShop("Pay E");
    const before = await sub(E.tenantId);
    const ref = `${E.tenantId}_lifetime_${Date.now()}`;
    const payload = { ProductCode: "P", Amount: "99999", ProductType: "Direct", PaymentMethod: "Card", status: "PAID", easykashRef: `ek-${tag()}`, customerReference: ref } as Record<string, string>;
    payload.signatureHash = createHmac("sha512", process.env.EASYKASH_HMAC_SECRET!)
      .update([payload.ProductCode, payload.Amount, payload.ProductType, payload.PaymentMethod, payload.status, payload.easykashRef, payload.customerReference].join(""))
      .digest("hex");
    const out = await processEasyKashPayment(payload);
    expect(out.kind).toBe("ignored");
    expect((await sub(E.tenantId)).status).toBe(before.status);
  });
});

// ── Round 2: M-5 (blank provider ref) and L-B2 (attempt amount, not price) ──
describe("M-5 cleanProviderRef", async () => {
  const { cleanProviderRef } = await import("@/lib/payments/easykash");
  it("treats missing, null, empty and whitespace refs as absent", () => {
    for (const v of [undefined, null, "", "   ", "\t\n", {}, [], Number.NaN, "x".repeat(201)]) {
      expect(cleanProviderRef(v)).toBeUndefined();
    }
    expect(cleanProviderRef(" ek-1 ")).toBe("ek-1");
    expect(cleanProviderRef(12345)).toBe("12345");
  });
});

describe.skipIf(!hasTestDb)("M-5 / L-B2 EasyKash inquiry settlement", () => {
  // The inquiry API is stubbed: no request leaves the process.
  function stubInquiry(body: Record<string, unknown>) {
    process.env.EASYKASH_API_KEY = "test-only";
    process.env.EASYKASH_BASE_URL = "https://easykash.invalid";
    return vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      expect(String(url)).toBe("https://easykash.invalid/api/cash-api/inquire");
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    });
  }

  it("payments whose inquiry has no easykashRef each activate (no shared 'easykash:' id)", async () => {
    for (const missing of [{}, { easykashRef: "" }, { easykashRef: "   " }, { easykashRef: null }]) {
      const shops = [await makeShop("EK M5 a"), await makeShop("EK M5 b")];
      for (const s of shops) {
        const ref = `${s.tenantId}_m1_${Date.now()}`;
        await recordPendingAttempt({ tenantId: s.tenantId, paymobOrderId: ref, amountEgp: 845, planKey: "m1", provider: "easykash" });
        const spy = stubInquiry({ status: "PAID", Amount: 845, PaymentMethod: "Card", ...missing });
        try {
          const out = await processEasyKashPayment({ customerReference: ref }, { confirmViaInquiry: true });
          expect(out.kind).toBe("activated");
        } finally {
          spy.mockRestore();
        }
        const [row] = await attempts(s.tenantId, ref);
        expect(row.status).toBe("succeeded");
        expect(row.paymobTransactionId).toBe(`easykash:ref:${ref}`);
        expect((await sub(s.tenantId)).status).toBe("active");
      }
    }
  });

  it("a real provider ref is used as the id, and the confirm after a callback stays a no-op", async () => {
    const s = await makeShop("EK M5 c");
    const ref = `${s.tenantId}_m1_${Date.now()}`;
    await recordPendingAttempt({ tenantId: s.tenantId, paymobOrderId: ref, amountEgp: 845, planKey: "m1", provider: "easykash" });
    const ekRef = `ek-${tag()}`;
    let spy = stubInquiry({ status: "PAID", Amount: "845", easykashRef: ` ${ekRef} ` });
    try {
      expect((await processEasyKashPayment({ customerReference: ref }, { confirmViaInquiry: true })).kind).toBe("activated");
    } finally {
      spy.mockRestore();
    }
    expect((await attempts(s.tenantId, ref))[0].paymobTransactionId).toBe(`easykash:${ekRef}`);
    // Same payment confirmed again without the provider ref → different id,
    // but the order is already paid → acknowledged, never credited twice.
    const before = await sub(s.tenantId);
    spy = stubInquiry({ status: "PAID", Amount: "845" });
    try {
      const again = await processEasyKashPayment({ customerReference: ref }, { confirmViaInquiry: true });
      expect(again.kind).toBe("ignored");
    } finally {
      spy.mockRestore();
    }
    expect((await sub(s.tenantId)).currentPeriodEndsAt?.getTime()).toBe(before.currentPeriodEndsAt?.getTime());
    expect((await attempts(s.tenantId, ref)).filter((r) => r.status === "succeeded")).toHaveLength(1);
  });

  it("L-B2: the paid amount is checked against the attempt's recorded amount, not today's plan price", async () => {
    const s = await makeShop("EK LB2");
    // Checkout happened at an older, lower price (100 EGP, below today's m1 price).
    const ref = `${s.tenantId}_m1_${Date.now()}`;
    await recordPendingAttempt({ tenantId: s.tenantId, paymobOrderId: ref, amountEgp: 100, planKey: "m1", provider: "easykash" });
    let spy = stubInquiry({ status: "PAID", Amount: "99.99" });
    try {
      const low = await processEasyKashPayment({ customerReference: ref }, { confirmViaInquiry: true });
      expect(low).toMatchObject({ kind: "rejected", reason: "amount mismatch" });
    } finally {
      spy.mockRestore();
    }
    expect((await attempts(s.tenantId, ref))[0].status).toBe("pending");
    spy = stubInquiry({ status: "PAID", Amount: "100" });
    try {
      expect((await processEasyKashPayment({ customerReference: ref }, { confirmViaInquiry: true })).kind).toBe("activated");
    } finally {
      spy.mockRestore();
    }
  });

  it("a transaction id already used by another tenant is a duplicate (constraint-checked), not an error", async () => {
    const s = await makeShop("EK dup");
    const used = `dup-x-${tag()}`;
    await withTenant(B.tenantId, (tx) =>
      tx.insert(paymentAttempts).values({ tenantId: B.tenantId, paymobOrderId: `x-${tag()}`, paymobTransactionId: used, amountEgp: "1", status: "failed" }),
    );
    const order = `po-${tag()}`;
    await recordPendingAttempt({ tenantId: s.tenantId, paymobOrderId: order, amountEgp: 845, planKey: "m1", provider: "paymob" });
    const out = await settleAttempt({
      tenantId: s.tenantId, paymobOrderId: order, paymobTransactionId: used,
      paidAmountEgp: 845, amountRule: "exact", success: true, rawPayload: {},
    });
    expect(out.kind).toBe("duplicate");
  });
});
