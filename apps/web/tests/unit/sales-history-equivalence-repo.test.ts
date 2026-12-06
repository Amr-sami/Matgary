/**
 * Audit 2026-12, final phase (A-4) — the POS sales-history page is computed
 * on the server. For every case below, the new endpoint must equal what the
 * browser computed from the old 60-day download:
 *
 *   OLD  listSales(60-day window) → JSON → revived Sale[] → the page's
 *        filter/sort/paging and each card's computation, copied VERBATIM
 *        below, run in the browser's time zone (Africa/Cairo here, DST and
 *        all).
 *   NEW  POST /api/sales/history over the wire.
 *
 * Covers date ranges, search, payment and collection filters, every sort,
 * empty results, many pages, rows sharing one timestamp, sales recorded while
 * paging, money to the piaster (exact float equality), cross-tenant
 * isolation, and the selection export. The base order is newest first with
 * id as the tie-breaker on both sides (the old order of equal timestamps was
 * whatever the database returned).
 *
 * Real DB (skipped unless DATABASE_URL names a "test" database).
 */
process.env.TZ = "Africa/Cairo";

import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";

const ctx = vi.hoisted(() => ({ value: null as null | Record<string, unknown> }));
vi.mock("@/lib/api/auth-helpers", () => ({ requireTenant: async () => ({ ok: true, ctx: ctx.value }) }));
vi.mock("@/lib/api/branch-context", () => ({
  resolveBranchFilter: async (c: { branchId: string }) => ({ ok: true, branchId: c.branchId }),
}));

const { db } = await import("@/lib/db");
const { branches, categories, products, sales, tenants } = await import("@/lib/db/schema");
const { POST, GET } = await import("@/app/api/sales/history/route");
const { listSales } = await import("@/lib/repo/operations");
const { buildCustomerAggregates } = await import("@/lib/customers");
const { browserBoundaries } = await import("@/lib/sales/history-model");
import type { Sale } from "@/lib/types";

const hasTestDb = /test/i.test(process.env.DATABASE_URL ?? "");
type T = { tenantId: string; branchId: string; catIds: string[] };
const made: T[] = [];
const DAY = 86_400_000;

async function seed(label: string, n: number): Promise<T> {
  const tag = Math.random().toString(36).slice(2, 8);
  return db.transaction(async (tx) => {
    const [t] = await tx.insert(tenants).values({ name: `SH ${label}`, slug: `sh-${label}-${tag}` }).returning({ id: tenants.id });
    await tx.execute(sql`select set_config('app.tenant_id', ${t!.id}, true)`);
    const [b] = await tx.insert(branches).values({ tenantId: t!.id, slug: "main", name: "Main", isPrimary: true }).returning({ id: branches.id });
    const cats = await tx.insert(categories).values([0, 1, 2].map((i) => ({ tenantId: t!.id, branchId: b!.id, key: `c${i}`, label: `Cat ${i}`, position: i }))).returning({ id: categories.id });
    const ps = await tx.insert(products).values([0, 1, 2, 3, 4, 5].map((i) => ({ tenantId: t!.id, branchId: b!.id, categoryId: cats[i % 3]!.id, name: `Item ${i}`, quantity: 1000, price: "10" }))).returning({ id: products.id });
    const now = Date.now();
    // A shared timestamp for ~15% of rows (tie-breaking), and a spread over 70 days (some outside the window).
    const shared = new Date(now - 3 * DAY + 1234);
    const totals = [10, 25.5, 99.99, 0.01, 1234.56, 7.25, 333.33];
    const rows = [];
    for (let i = 0; i < n; i++) {
      const total = totals[i % totals.length]!;
      const qty = 1 + (i % 5);
      const disc = i % 6 === 0 ? Math.round(total * 10) / 100 : 0;
      rows.push({
        tenantId: t!.id, branchId: b!.id, productId: ps[i % 6]!.id, productName: `Item ${i % 6}`, categoryId: cats[i % 3]!.id,
        attributesSnapshot: i % 4 === 0 ? { gender: "رجالي" } : i % 4 === 1 ? { gender: "حريمي" } : null,
        brand: i % 5 === 0 ? null : i % 5 === 1 ? " Nike " : i % 5 === 2 ? "Adidas" : "أديداس",
        invoiceId: i % 9 === 0 ? null : `INV-${label}-${Math.floor(i / 3)}`,
        quantitySold: qty, pricePerUnit: String(total), subtotal: String(total + disc), totalPrice: String(total),
        discountType: disc ? "fixed" : null, discountValue: disc ? String(disc) : null, discountAmount: disc ? String(disc) : null,
        costPriceAtSale: i % 7 === 0 ? null : String(Math.round(total * 60) / 100 / qty + (i % 11 === 0 ? total : 0)),
        saleDate: i % 7 === 3 ? shared : new Date(now - (i % 70) * DAY - (i % 24) * 3_600_000 - i * 1000),
        isReturned: i % 13 === 0,
        note: i % 8 === 0 ? "gift wrap" : null,
        customerName: i % 3 === 0 ? `Customer ${i % 10}` : null,
        customerPhone: i % 3 === 0 ? `+2010000000${i % 10}` : null,
        paymentMethod: ["cash", "instapay", "wallet", "card", "deferred"][i % 5]!,
        isPaid: i % 5 !== 4,
        amountPaid: i % 5 === 4 ? "0" : String(total),
        collectionStatus: i % 5 === 1 ? (["pending", "confirmed", "rejected"] as const)[i % 3] : null,
      });
    }
    await tx.insert(sales).values(rows);
    return { tenantId: t!.id, branchId: b!.id, catIds: cats.map((c) => c.id) };
  });
}

// ── OLD browser code, verbatim ────────────────────────────────────────────
type F = { start: number | null; end: number | null; category: string | null; gender: string | null; brand: string | null; status: "all" | "sold" | "returned"; discountOnly: boolean; collectionsOn: boolean; pay: string | null; collection: string | null; query: string; sort: string };
function oldFiltered(sales: Sale[], f: F): { ranged: Sale[]; filtered: Sale[] } {
  const start = f.start != null ? new Date(f.start) : null;
  const end = f.end != null ? new Date(f.end) : null;
  const dateRangedSales = sales.filter((s) => {
    const t = s.saleDate.getTime();
    if (start && t < start.getTime()) return false;
    if (end && t > end.getTime()) return false;
    return true;
  });
  const q = f.query.trim().toLowerCase();
  const result = dateRangedSales.filter((s) => {
    if (f.category && s.category !== f.category) return false;
    if (f.gender && s.gender !== f.gender) return false;
    if (f.brand && s.brand !== f.brand) return false;
    if (f.status === "sold" && s.isReturned) return false;
    if (f.status === "returned" && !s.isReturned) return false;
    if (f.discountOnly && !(s.discountAmount && s.discountAmount > 0)) return false;
    if (f.collectionsOn && f.pay && s.paymentMethod !== f.pay) return false;
    if (f.collectionsOn && f.collection) {
      if (f.collection === "any" ? s.collectionStatus == null : s.collectionStatus !== f.collection) return false;
    }
    if (q) {
      const hay = `${s.productName} ${s.brand || ""} ${s.note || ""} ${s.customerName || ""} ${s.customerPhone || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const sorted = [...result];
  sorted.sort((a, b) => {
    switch (f.sort) {
      case "newest": return b.saleDate.getTime() - a.saleDate.getTime();
      case "oldest": return a.saleDate.getTime() - b.saleDate.getTime();
      case "totalDesc": return b.totalPrice - a.totalPrice;
      case "totalAsc": return a.totalPrice - b.totalPrice;
      case "qtyDesc": return b.quantitySold - a.quantitySold;
      default: return a.quantitySold - b.quantitySold;
    }
  });
  return { ranged: dateRangedSales, filtered: sorted };
}
function oldBrands(sales: Sale[]) {
  const set = new Set<string>();
  for (const s of sales) if (s.brand && s.brand.trim()) set.add(s.brand.trim());
  return Array.from(set).sort((a, b) => a.localeCompare(b, "ar"));
}
function oldKpis(sales: Sale[]) {
  const active = sales.filter((s) => !s.isReturned);
  const invoices = active.length;
  const revenue = active.reduce((s, x) => s + x.totalPrice, 0);
  const grossSubtotal = active.reduce((s, x) => s + x.subtotal, 0);
  const totalDiscount = active.reduce((s, x) => s + (x.discountAmount || 0), 0);
  let profit = 0, lossAmount = 0, lossLines = 0;
  for (const x of active) {
    const cost = typeof x.costPriceAtSale === "number" ? x.costPriceAtSale * x.quantitySold : 0;
    const linePnL = x.totalPrice - cost;
    profit += linePnL;
    if (linePnL < 0) { lossLines += 1; lossAmount += linePnL; }
  }
  const avgBasket = invoices > 0 ? Math.round(revenue / invoices) : 0;
  const avgDiscountFraction = grossSubtotal > 0 ? totalDiscount / grossSubtotal : 0;
  return { invoices, revenue, grossSubtotal, totalDiscount, profit, lossAmount, lossLines, avgBasket, avgDiscountFraction };
}
function oldChart(sales: Sale[], now: Date, days = 30) {
  const out: { date: Date; total: number }[] = [];
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  for (let i = days - 1; i >= 0; i--) { const d = new Date(today); d.setDate(today.getDate() - i); out.push({ date: d, total: 0 }); }
  for (const s of sales) {
    if (s.isReturned) continue;
    const sd = new Date(s.saleDate); sd.setHours(0, 0, 0, 0);
    const idx = out.findIndex((b) => b.date.getTime() === sd.getTime());
    if (idx >= 0) out[idx]!.total += s.totalPrice;
  }
  return out.map((b) => b.total);
}
function oldTopProducts(sales: Sale[], limit = 5) {
  const map = new Map<string, { name: string; brand?: string; qty: number; revenue: number }>();
  for (const s of sales) {
    if (s.isReturned) continue;
    const cur = map.get(s.productId) || { name: s.productName, brand: s.brand, qty: 0, revenue: 0 };
    cur.qty += s.quantitySold; cur.revenue += s.totalPrice; map.set(s.productId, cur);
  }
  return Array.from(map.values()).sort((a, b) => b.revenue - a.revenue).slice(0, limit);
}
function oldHours(sales: Sale[]) {
  const out = Array.from({ length: 24 }, (_, h) => ({ hour: h, count: 0, revenue: 0 }));
  for (const s of sales) { if (s.isReturned) continue; const h = new Date(s.saleDate).getHours(); out[h]!.count += 1; out[h]!.revenue += s.totalPrice; }
  return out;
}
function oldDayCompare(sales: Sale[], now: Date) {
  const startToday = new Date(now); startToday.setHours(0, 0, 0, 0);
  const endToday = new Date(now); endToday.setHours(23, 59, 59, 999);
  const startLast = new Date(startToday); startLast.setDate(startLast.getDate() - 7);
  const endLast = new Date(endToday); endLast.setDate(endLast.getDate() - 7);
  let today = 0, lastWeek = 0, todayCount = 0, lastCount = 0;
  for (const s of sales) {
    if (s.isReturned) continue;
    const ts = s.saleDate.getTime();
    if (ts >= startToday.getTime() && ts <= endToday.getTime()) { today += s.totalPrice; todayCount += 1; }
    else if (ts >= startLast.getTime() && ts <= endLast.getTime()) { lastWeek += s.totalPrice; lastCount += 1; }
  }
  return { today, lastWeek, todayCount, lastCount };
}
const revive = (r: Record<string, unknown>) => ({ ...r, saleDate: new Date(r.saleDate as string), returnedAt: r.returnedAt ? new Date(r.returnedAt as string) : undefined, paidAt: r.paidAt ? new Date(r.paidAt as string) : undefined, partialPaidAt: r.partialPaidAt ? new Date(r.partialPaidAt as string) : undefined }) as Sale;
const baseOrderOld = (rows: Sale[]) => [...rows].sort((a, b) => b.saleDate.getTime() - a.saleDate.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));

// The old client's data: GET /api/sales (60 days before asOf), over the wire.
async function oldWindow(t: T, asOf: Date): Promise<Sale[]> {
  const rows = await listSales(t.tenantId, t.branchId, new Date(asOf.getTime() - 60 * DAY), asOf);
  return baseOrderOld((JSON.parse(JSON.stringify(rows)) as Record<string, unknown>[]).map(revive));
}

async function post(t: T, body: Record<string, unknown>) {
  ctx.value = { tenantId: t.tenantId, branchId: t.branchId, role: "owner", permissions: [] }; // owner: full money visibility (SEC-09)
  const res = await POST(new NextRequest("http://localhost/api/sales/history", { method: "POST", body: JSON.stringify(body) }));
  expect(res.status).toBe(200);
  return JSON.parse(await res.text()).data;
}

const base: F = { start: null, end: null, category: null, gender: null, brand: null, status: "all", discountOnly: false, collectionsOn: false, pay: null, collection: null, query: "", sort: "newest" };
function bodyFor(f: F, page: number, pageSize: number, asOf: Date, now: Date, selectedIds?: string[]) {
  const b = browserBoundaries(now, 30);
  return { asOf: asOf.toISOString(), filters: f, page, pageSize, tz: "Africa/Cairo", dayStarts: b.dayStarts, dayCompare: b.dayCompare, selectedIds };
}

async function compare(t: T, f: F, pageSize = 25) {
  const now = new Date();
  const asOf = new Date(now.getTime() - 1);
  const win = await oldWindow(t, asOf);
  const { ranged, filtered } = oldFiltered(win, f);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const seen: string[] = [];
  for (let p = 1; p <= pages; p++) {
    const d = await post(t, bodyFor(f, p, pageSize, asOf, now));
    expect(d.total).toBe(filtered.length);
    expect(d.page).toBe(p);
    expect(d.rows.map((r: { id: string }) => r.id)).toEqual(filtered.slice((p - 1) * pageSize, p * pageSize).map((s) => s.id));
    // Every field of every row as the old client had it.
    expect(d.rows.map(revive)).toEqual(filtered.slice((p - 1) * pageSize, p * pageSize));
    seen.push(...d.rows.map((r: { id: string }) => r.id));
    if (p === 1) {
      expect(d.brands).toEqual(oldBrands(win));
      expect(d.kpis).toEqual(oldKpis(ranged)); // exact: toEqual on numbers is Object.is per field
      expect(d.dayTotals).toEqual(oldChart(ranged, now));
      expect(d.topProducts).toEqual(JSON.parse(JSON.stringify(oldTopProducts(ranged))));
      expect(d.hours).toEqual(oldHours(ranged));
      expect(d.dayCompare).toEqual(oldDayCompare(win, now));
      const oldTop = buildCustomerAggregates(ranged).sort((a, b) => b.lifetimeValue - a.lifetimeValue).slice(0, 5);
      expect(d.topCustomers.map((c: { key: string; lifetimeValue: number; outstandingBalance: number; invoiceCount: number }) => [c.key, c.lifetimeValue, c.outstandingBalance, c.invoiceCount]))
        .toEqual(oldTop.map((c) => [c.key, c.lifetimeValue, c.outstandingBalance, c.invoiceCount]));
    }
  }
  expect(new Set(seen).size).toBe(seen.length);
  expect(seen.length).toBe(filtered.length);
  return { filtered, ranged };
}

beforeAll(async () => {
  if (!hasTestDb) return;
  made.push(await seed("a", 420), await seed("b", 60));
});

describe.skipIf(!hasTestDb)("POS sales history: server = old browser computation", () => {
  it("defaults: newest first, every page, every card, money exact", async () => {
    const { filtered } = await compare(made[0]!, base);
    expect(filtered.length).toBeGreaterThan(100); // several pages
  });

  it.each(["oldest", "totalDesc", "totalAsc", "qtyDesc", "qtyAsc"])("sort %s", async (sort) => {
    await compare(made[0]!, { ...base, sort });
  });

  it("date ranges: last 7 days, a custom past range, today only", async () => {
    const now = new Date();
    const sod = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); };
    const eod = (d: Date) => { const x = new Date(d); x.setHours(23, 59, 59, 999); return x.getTime(); };
    await compare(made[0]!, { ...base, start: sod(new Date(now.getTime() - 6 * DAY)), end: eod(now) });
    await compare(made[0]!, { ...base, start: sod(new Date(now.getTime() - 40 * DAY)), end: eod(new Date(now.getTime() - 20 * DAY)) });
    await compare(made[0]!, { ...base, start: sod(now), end: eod(now) });
  });

  it("search (name, brand, note, customer, phone, and across a field boundary)", async () => {
    for (const query of ["item 3", "nike", "GIFT", "customer 4", "+2010000000", "adidas gift", "أديداس"]) {
      await compare(made[0]!, { ...base, query });
    }
  });

  it("category, gender, brand, status, discount filters", async () => {
    const t = made[0]!;
    await compare(t, { ...base, category: t.catIds[1]! });
    await compare(t, { ...base, gender: "حريمي" });
    await compare(t, { ...base, brand: "Adidas" });
    await compare(t, { ...base, status: "returned" });
    await compare(t, { ...base, status: "sold", discountOnly: true });
  });

  it("payment and collection filters apply only when collections are on (the page's rule)", async () => {
    for (const pay of ["cash", "instapay", "deferred"]) await compare(made[0]!, { ...base, collectionsOn: true, pay });
    for (const collection of ["any", "pending", "confirmed", "rejected"]) await compare(made[0]!, { ...base, collectionsOn: true, collection });
    await compare(made[0]!, { ...base, collectionsOn: false, pay: "cash" });
  });

  it("empty result", async () => {
    const { filtered } = await compare(made[0]!, { ...base, query: "no-such-sale-zzz" });
    expect(filtered).toHaveLength(0);
  });

  it("rows sharing one timestamp come in a deterministic order across pages", async () => {
    const d1 = await post(made[0]!, bodyFor(base, 1, 7, new Date(), new Date()));
    const d2 = await post(made[0]!, bodyFor(base, 1, 7, new Date(d1.asOf), new Date()));
    expect(d2.rows.map((r: { id: string }) => r.id)).toEqual(d1.rows.map((r: { id: string }) => r.id));
    await compare(made[0]!, base, 7); // small pages split the shared-timestamp group
  });

  it("a page past the end is clamped to the last page", async () => {
    const d = await post(made[0]!, bodyFor(base, 10_000, 50, new Date(), new Date()));
    expect(d.page).toBe(Math.ceil(d.total / 50));
  });

  it("sales recorded while paging never shift rows: no duplicates, none missing", async () => {
    const t = made[0]!;
    const first = await post(t, bodyFor(base, 1, 25, new Date(), new Date()));
    const asOf = new Date(first.asOf);
    const expected = oldFiltered(await oldWindow(t, asOf), base).filtered.map((s) => s.id);
    // New sales land between page requests.
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.tenant_id', ${t.tenantId}, true)`);
      const [p] = await tx.select({ id: products.id }).from(products).where(sql`${products.tenantId} = ${t.tenantId}`).limit(1);
      await tx.insert(sales).values(Array.from({ length: 30 }, (_, i) => ({
        tenantId: t.tenantId, branchId: t.branchId, productId: p!.id, productName: "Late", categoryId: t.catIds[0]!,
        quantitySold: 1, pricePerUnit: "1", subtotal: "1", totalPrice: "1", saleDate: new Date(Date.now() + i),
      })));
    });
    const ids: string[] = [...first.rows.map((r: { id: string }) => r.id)];
    for (let p = 2; p <= Math.ceil(first.total / 25); p++) {
      const d = await post(t, { ...bodyFor(base, p, 25, asOf, new Date()) });
      expect(d.total).toBe(first.total);
      ids.push(...d.rows.map((r: { id: string }) => r.id));
    }
    expect(ids).toEqual(expected);
    // A fresh page 1 (no asOf) does show them.
    const fresh = await post(t, { ...bodyFor(base, 1, 25, new Date(), new Date()), asOf: null });
    expect(fresh.total).toBe(first.total + 30);
  });

  it("an asOf in the future is clamped to now", async () => {
    const d = await post(made[0]!, bodyFor(base, 1, 10, new Date(Date.now() + 365 * DAY), new Date()));
    expect(Date.parse(d.asOf)).toBeLessThanOrEqual(Date.now());
  });

  it("selection export: ticked rows that still match the filters, in table order", async () => {
    const t = made[0]!;
    const asOf = new Date();
    const win = await oldWindow(t, asOf);
    const all = oldFiltered(win, base).filtered;
    const ticked = [all[3]!.id, all[0]!.id, all[200]!.id, all[50]!.id];
    const f: F = { ...base, sort: "totalDesc" };
    const d = await post(t, bodyFor(f, 1, 1, asOf, new Date(), ticked));
    const expected = oldFiltered(win, f).filtered.filter((s) => ticked.includes(s.id));
    expect(d.selected.map(revive)).toEqual(expected);
    // A filter that excludes some ticked rows drops them, as the page did.
    const g: F = { ...base, status: "returned" };
    const d2 = await post(t, bodyFor(g, 1, 1, asOf, new Date(), ticked));
    expect(d2.selected.map((r: { id: string }) => r.id)).toEqual(oldFiltered(win, g).filtered.filter((s) => ticked.includes(s.id)).map((s) => s.id));
  });

  it("invoice receipt lines = the page's lookup (non-returned lines of that invoice)", async () => {
    const t = made[0]!;
    const asOf = new Date();
    const win = await oldWindow(t, asOf);
    const inv = win.find((s) => s.invoiceId && win.filter((x) => x.invoiceId === s.invoiceId).length > 1)!.invoiceId!;
    ctx.value = { tenantId: t.tenantId, branchId: t.branchId, role: "owner", permissions: [] }; // owner: full money visibility (SEC-09)
    const res = await GET(new NextRequest(`http://localhost/api/sales/history?invoice=${inv}&asOf=${asOf.toISOString()}`));
    const got = (JSON.parse(await res.text()).data as Record<string, unknown>[]).map(revive);
    expect(got).toEqual(win.filter((s) => s.invoiceId === inv && !s.isReturned));
  });

  it("tenants never see each other's sales, cards or selection", async () => {
    const [a, b] = made as [T, T];
    const now = new Date();
    const aIds = new Set((await oldWindow(a, now)).map((s) => s.id));
    const dB = await post(b, bodyFor(base, 1, 200, now, now, [...aIds].slice(0, 20)));
    for (const r of dB.rows) expect(aIds.has(r.id)).toBe(false);
    expect(dB.selected).toHaveLength(0);
    expect(dB.total).toBe(oldFiltered(await oldWindow(b, now), base).filtered.length);
    await compare(b, base);
  });

  it("rejects malformed input", async () => {
    ctx.value = { tenantId: made[0]!.tenantId, branchId: made[0]!.branchId, role: "owner", permissions: [] }; // owner: full money visibility (SEC-09)
    const bad = async (body: unknown) =>
      (await POST(new NextRequest("http://localhost/api/sales/history", { method: "POST", body: JSON.stringify(body) }))).status;
    expect(await bad({ ...bodyFor(base, 1, 10, new Date(), new Date()), tz: "Not/AZone" })).toBe(400);
    expect(await bad({ ...bodyFor(base, 1, 10, new Date(), new Date()), pageSize: 100000 })).toBe(400);
    expect(await bad({ ...bodyFor(base, 1, 10, new Date(), new Date()), selectedIds: ["x"] })).toBe(400);
    expect(await bad(null)).toBe(400);
  });
});
