/**
 * Audit 2026-12 follow-up — the customers page and the POS autocomplete now
 * receive per-customer summaries computed on the server, and a customer's
 * lines only when their row is expanded. Everything must equal what the
 * browser used to compute from the full record list:
 *
 *   OLD  /api/customers/records (records over the wire, JSON) →
 *        buildCustomerAggregatesGeneric / SaleForm pastCustomers (verbatim
 *        copy below) / the page's salesWithCustomer filter / CustomerRow's
 *        per-key filter.
 *   NEW  ?view=summary and ?key=… over the wire, revived.
 *
 * Money compared with toBe (exact float equality), not toBeCloseTo.
 * The data covers: phone vs name-only customers, padded phones/names,
 * whitespace-only phones, a phone that literally starts with "name:",
 * the same phone under several names, deferred / partial / legacy payment
 * rows, returns, lines without an invoice id, and a second tenant.
 *
 * Real DB (skipped unless DATABASE_URL names a "test" database).
 */
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

const ctx = vi.hoisted(() => ({ value: null as null | Record<string, unknown> }));
vi.mock("@/lib/api/auth-helpers", () => ({ requireTenant: async () => ({ ok: true, ctx: ctx.value }) }));
vi.mock("@/lib/api/branch-context", () => ({
  resolveBranchFilter: async (c: { branchId: string }) => ({ ok: true, branchId: c.branchId }),
}));

const { db } = await import("@/lib/db");
const { branches, categories, products, sales, tenants, users, tenantMembers } = await import("@/lib/db/schema");
const { GET } = await import("@/app/api/customers/records/route");
const { buildCustomerAggregatesGeneric } = await import("@/lib/customers");
const { aggregateFromWire } = await import("@/lib/customer-page-model");

const hasTestDb = /test/i.test(process.env.DATABASE_URL ?? "");
type T = { tenantId: string; branchId: string };
const tenantsMade: T[] = [];

async function seed(label: string, n: number): Promise<T> {
  const tag = Math.random().toString(36).slice(2, 8);
  return db.transaction(async (tx) => {
    const [u] = await tx.insert(users).values({ email: `cs-${label}-${tag}@iso.test`, name: "CS", passwordHash: "x" }).returning({ id: users.id });
    const [t] = await tx.insert(tenants).values({ name: `CS ${label}`, slug: `cs-${label}-${tag}` }).returning({ id: tenants.id });
    await tx.execute(sql`select set_config('app.tenant_id', ${t!.id}, true)`);
    const [b] = await tx.insert(branches).values({ tenantId: t!.id, slug: "main", name: "Main", isPrimary: true }).returning({ id: branches.id });
    await tx.insert(tenantMembers).values({ tenantId: t!.id, userId: u!.id, role: "owner" });
    const cats = await tx.insert(categories).values([0, 1, 2].map((i) => ({ tenantId: t!.id, branchId: b!.id, key: `c${i}`, label: `Cat ${i}`, position: i }))).returning({ id: categories.id });
    const [p] = await tx.insert(products).values({ tenantId: t!.id, branchId: b!.id, categoryId: cats[0]!.id, name: "P", quantity: 1000, price: "10" }).returning({ id: products.id });
    const phones = ["+201000000001", "  +201000000002 ", "+201000000003", "   ", "name:weird", "+201000000004"];
    const names = ["أحمد", " Mona ", "mona", "", "سارة  ", "Ziad"];
    const rows = [];
    for (let i = 0; i < n; i++) {
      const total = [10, 25.5, 99.99, 0.01, 1234.56, 7.25][i % 6]!;
      const mode = i % 7;
      const phone = i % 11 === 0 ? null : phones[i % phones.length]!;
      const name = i % 13 === 0 ? null : names[(i * 7) % names.length]!;
      rows.push({
        tenantId: t!.id, branchId: b!.id, productId: p!.id, productName: `Line ${i}`, categoryId: cats[i % 3]!.id,
        invoiceId: i % 9 === 0 ? null : `INV-${Math.floor(i / 3)}`,
        quantitySold: 1 + (i % 4), pricePerUnit: String(total), subtotal: String(total), totalPrice: String(total),
        saleDate: new Date(Date.UTC(2026, 10, 1 + (i % 28), i % 24, i % 60, i % 50)),
        isReturned: i % 17 === 0,
        customerName: name, customerPhone: phone,
        paymentMethod: mode === 0 ? "deferred" : mode === 1 ? "cash" : mode === 2 ? "instapay" : "card",
        isPaid: mode !== 0,
        amountPaid: mode === 0 ? "0" : mode === 3 ? String(Math.round(total * 50) / 100) : String(total),
      });
    }
    await tx.insert(sales).values(rows);
    return { tenantId: t!.id, branchId: b!.id };
  });
}

async function call(t: T, qs: string) {
  ctx.value = { tenantId: t.tenantId, branchId: t.branchId, role: "owner", permissions: [] };
  const res = await GET(new NextRequest(`http://localhost/api/customers/records${qs}`));
  expect(res.status).toBe(200);
  return JSON.parse(await res.text()).data; // over the wire, like the browser
}

// The OLD browser side, verbatim.
type Rec = { id: string; invoiceId?: string; totalPrice: number; saleDate: Date; isReturned: boolean; customerName?: string; customerPhone?: string; category: string; paymentMethod?: string; isPaid?: boolean; amountPaid?: number };
function oldToRecord(s: Record<string, unknown>): Rec {
  return {
    id: s.id as string, invoiceId: s.invoiceId as string | undefined, productId: s.productId, productName: s.productName,
    category: s.category as string, totalPrice: s.totalPrice as number, saleDate: new Date(s.saleDate as string),
    isReturned: s.isReturned as boolean, customerName: s.customerName as string | undefined, customerPhone: s.customerPhone as string | undefined,
    paymentMethod: s.paymentMethod as string | undefined, isPaid: s.isPaid as boolean | undefined, amountPaid: s.amountPaid as number | undefined,
  } as Rec;
}
function oldPastCustomers(customerRecords: Rec[]) {
  const map = new Map<string, { name: string; phone: string; lastVisit: number; invoiceIds: Set<string>; lifetimeValue: number }>();
  for (const s of customerRecords) {
    if (s.isReturned) continue;
    const name = (s.customerName || "").trim();
    const phone = (s.customerPhone || "").trim();
    if (!name && !phone) continue;
    const key = phone || `name:${name.toLowerCase()}`;
    const cur = map.get(key) || { name, phone, lastVisit: s.saleDate.getTime(), invoiceIds: new Set<string>(), lifetimeValue: 0 };
    cur.lifetimeValue += s.totalPrice;
    if (s.invoiceId) cur.invoiceIds.add(s.invoiceId);
    const ts = s.saleDate.getTime();
    if (ts > cur.lastVisit) cur.lastVisit = ts;
    if (name && !cur.name) cur.name = name;
    if (phone && !cur.phone) cur.phone = phone;
    map.set(key, cur);
  }
  return Array.from(map.values())
    .map((v) => ({ name: v.name, phone: v.phone, invoiceCount: v.invoiceIds.size, lifetimeValue: v.lifetimeValue }))
    .sort((a, b) => (b.lifetimeValue || 0) - (a.lifetimeValue || 0));
}
const oldKey = (s: Rec) => (s.customerPhone || "").trim() || `name:${(s.customerName || "").trim().toLowerCase()}`;
const strip = (a: object) => { const rest = { ...(a as Record<string, unknown>) }; delete rest.invoiceIds; return rest; };

beforeAll(async () => {
  if (!hasTestDb) return;
  tenantsMade.push(await seed("a", 600), await seed("b", 150));
});

describe.skipIf(!hasTestDb)("customer summaries = the old browser-side computation", () => {
  it.each([0, 1])("tenant %i: aggregates, suggestions, counts and diagnostics are identical", async (idx) => {
    const t = tenantsMade[idx]!;
    const old = await call(t, "");
    const records: Rec[] = old.records.map(oldToRecord);
    const oldAggs = buildCustomerAggregatesGeneric(records);
    const oldSalesWithCustomer = records.filter((s) => !s.isReturned && ((s.customerName || "").trim() || (s.customerPhone || "").trim())).length;

    const neu = await call(t, "?view=summary");
    const newAggs = neu.customers.map(aggregateFromWire);

    expect(newAggs.length).toBe(oldAggs.length);
    expect(newAggs.map(strip)).toEqual(oldAggs.map(strip));
    // Money to the piaster: exact equality on every customer.
    for (let i = 0; i < oldAggs.length; i++) {
      expect(newAggs[i]!.lifetimeValue).toBe(oldAggs[i]!.lifetimeValue);
      expect(newAggs[i]!.outstandingBalance).toBe(oldAggs[i]!.outstandingBalance);
    }
    const sum = (xs: { outstandingBalance: number }[]) => xs.reduce((s, c) => s + c.outstandingBalance, 0);
    expect(sum(newAggs)).toBe(sum(oldAggs));

    expect(neu.suggestions).toEqual(oldPastCustomers(records));
    expect(neu.salesWithCustomer).toBe(oldSalesWithCustomer);
    expect(neu.totalActiveSales).toBe(old.totalActiveSales);
    expect(oldToRecord(neu.latestSale)).toEqual(oldToRecord(old.latestSale));
  });

  it("each customer's on-demand lines are exactly the lines the expanded row used to filter", async () => {
    const t = tenantsMade[0]!;
    const old = await call(t, "");
    const records: Rec[] = old.records.map(oldToRecord);
    const neu = await call(t, "?view=summary");
    const keys: string[] = neu.customers.map((c: { key: string }) => c.key);
    expect(keys).toContain("name:weird"); // the phone that looks like a name key
    expect(keys.some((k) => k.startsWith("name:") && k !== "name:weird")).toBe(true);
    for (const key of keys) {
      const want = records.filter((s) => !s.isReturned && oldKey(s) === key);
      const got: Rec[] = (await call(t, `?key=${encodeURIComponent(key)}`)).map(oldToRecord);
      expect(got.map((r) => r.id).sort()).toEqual(want.map((r) => r.id).sort());
      expect(got).toEqual(expect.arrayContaining(want));
      // Newest first, like the full list.
      for (let i = 1; i < got.length; i++) expect(got[i - 1]!.saleDate >= got[i]!.saleDate).toBe(true);
    }
  });

  it("lines stay inside the tenant", async () => {
    const [a, b] = tenantsMade as [T, T];
    const keyA = (await call(a, "?view=summary")).customers[0].key;
    const fromB: Rec[] = (await call(b, `?key=${encodeURIComponent(keyA)}`)).map(oldToRecord);
    const bIds = new Set((await call(b, "")).records.map((r: { id: string }) => r.id));
    for (const r of fromB) expect(bIds.has(r.id)).toBe(true);
    // And B's tenant never sees A's line ids.
    const aIds = new Set((await call(a, "")).records.map((r: { id: string }) => r.id));
    for (const r of fromB) expect(aIds.has(r.id)).toBe(false);
  });

  it("rejects an empty or oversized key", async () => {
    ctx.value = { tenantId: tenantsMade[0]!.tenantId, branchId: tenantsMade[0]!.branchId, role: "owner", permissions: [] };
    expect((await GET(new NextRequest("http://localhost/api/customers/records?key="))).status).toBe(400);
    expect((await GET(new NextRequest(`http://localhost/api/customers/records?key=${"x".repeat(301)}`))).status).toBe(400);
  });
});
