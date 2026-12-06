/**
 * Audit 2026-12, final phase (A-5) — offline POS search after a reload.
 * The decision "may this stored snapshot be shown to this identity" is a
 * pure function; every refusal case is pinned here. The browser-level flow
 * (reload offline, recovery, logout) is exercised against a production build
 * and recorded in the final report.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SNAPSHOT_TTL_MS, judgeSnapshotRow, searchSnapshot, isIdentity, sameIdentity } from "@/lib/offline/snapshot-guard";
import { buildPosSnapshot } from "@/lib/offline/snapshot-shape";
import type { Product } from "@/lib/types";

const me = { userId: "u1", tenantId: "t1", branchId: "b1" };
const now = 1_800_000_000_000;

function product(i: number, over: Partial<Product> = {}): Product {
  return {
    id: `p${i}`, name: `Casio ${i}`, category: "c1", gender: "", attributes: {}, brand: i % 2 ? "Casio" : undefined,
    quantity: i % 3, price: 100 + i, costPrice: 55, lowStockThreshold: 3, sku: `SKU-${i}`, tags: [],
    createdAt: new Date(0), updatedAt: new Date(0), ...over,
  };
}
function row(over: Record<string, unknown> = {}) {
  const payload = buildPosSnapshot({ branch: { id: "b1", name: "Main" }, fetchedAt: now - 60_000, products: [1, 2, 3, 4].map((i) => product(i)), categories: [] });
  return { key: "t1:b1", tenantId: "t1", branchId: "b1", userId: "u1", fetchedAt: now - 60_000, payload, ...over };
}

describe("judgeSnapshotRow", () => {
  it("shows a fresh snapshot of the same user, tenant and branch", () => {
    const v = judgeSnapshotRow(row(), me, now);
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.syncedAt).toBe(now - 60_000);
  });

  it("missing → missing", () => {
    expect(judgeSnapshotRow(null, me, now)).toEqual({ ok: false, reason: "missing" });
    expect(judgeSnapshotRow(undefined, me, now)).toEqual({ ok: false, reason: "missing" });
  });

  it("another tenant, another branch, another user, or a row from before this change → foreign", () => {
    expect(judgeSnapshotRow(row({ tenantId: "t2" }), me, now)).toEqual({ ok: false, reason: "foreign" });
    expect(judgeSnapshotRow(row({ branchId: "b2" }), me, now)).toEqual({ ok: false, reason: "foreign" });
    expect(judgeSnapshotRow(row({ userId: "u2" }), me, now)).toEqual({ ok: false, reason: "foreign" });
    const legacy = row();
    delete (legacy as Record<string, unknown>).userId;
    expect(judgeSnapshotRow(legacy, me, now)).toEqual({ ok: false, reason: "foreign" });
  });

  it.each([
    ["a string", "garbage"],
    ["no payload", { ...row(), payload: undefined }],
    ["products not an array", { ...row(), payload: { ...row().payload, products: "x" } }],
    ["a product without a price", { ...row(), payload: { ...row().payload, products: [{ id: "p", name: "n", brand: null, quantity: 1, sku: null, categoryId: "c" }] } }],
    ["a NaN quantity", { ...row(), payload: { ...row().payload, products: [{ id: "p", name: "n", brand: null, price: 1, quantity: NaN, sku: null, categoryId: "c" }] } }],
    ["a payload for another branch", { ...row(), payload: { ...row().payload, branch: { id: "b9", name: "x" } } }],
    ["no fetchedAt", { ...row(), fetchedAt: "yesterday" }],
  ])("corrupt: %s", (_label, r) => {
    expect(judgeSnapshotRow(r, me, now)).toEqual({ ok: false, reason: typeof r === "string" ? "corrupt" : "corrupt" });
  });

  it("older than 24 h, or stamped in the future → expired", () => {
    expect(judgeSnapshotRow(row({ fetchedAt: now - SNAPSHOT_TTL_MS - 1 }), me, now)).toEqual({ ok: false, reason: "expired" });
    expect(judgeSnapshotRow(row({ fetchedAt: now + 10 * 60_000 }), me, now)).toEqual({ ok: false, reason: "expired" });
    expect(judgeSnapshotRow(row({ fetchedAt: now - SNAPSHOT_TTL_MS + 1 }), me, now).ok).toBe(true);
  });
});

describe("offline snapshot contents and search", () => {
  it("never stores cost prices or more than the snapshot fields", () => {
    const snap = buildPosSnapshot({ branch: { id: "b1", name: "Main" }, fetchedAt: 1, products: [product(1)], categories: [] });
    expect(Object.keys(snap.products[0]!).sort()).toEqual(["attributes", "brand", "categoryId", "id", "name", "price", "quantity", "sku"]);
    expect(JSON.stringify(snap)).not.toContain("costPrice");
  });

  it("search = the POS rule: name, brand or sku, case-insensitive, in stock only", () => {
    const products = buildPosSnapshot({ branch: { id: "b1", name: "M" }, fetchedAt: 1, products: [0, 1, 2, 3, 4, 5].map((i) => product(i)), categories: [] }).products;
    expect(searchSnapshot(products, "casio 4").map((p) => p.id)).toEqual(["p4"]);
    expect(searchSnapshot(products, "sku-").map((p) => p.id)).toEqual(["p1", "p2", "p4", "p5"]); // p0, p3: quantity 0
    expect(searchSnapshot(products, "CASIO").length).toBe(4);
    expect(searchSnapshot(products, "   ")).toEqual([]);
  });

  it("identity helpers", () => {
    expect(isIdentity(me)).toBe(true);
    expect(isIdentity({ userId: "", tenantId: "t", branchId: "b" })).toBe(false);
    expect(isIdentity("x")).toBe(false);
    expect(sameIdentity(me, { ...me })).toBe(true);
    expect(sameIdentity(me, { ...me, tenantId: "t2" })).toBe(false);
  });
});

describe("no offline sale or stock change from cached data (source guards)", () => {
  const ROOT = path.resolve(__dirname, "../..");
  const read = (p: string) => fs.readFileSync(path.join(ROOT, p), "utf8");

  it("the offline panel cannot record a sale, queue one, or touch stock", () => {
    const src = read("components/sales/OfflineCatalogPanel.tsx");
    for (const forbidden of ["recordCartSale", "enqueue", "decrementSnapshotStock", "fetch(", "onSubmit", "useCart", "method: \"POST\""]) {
      expect(src).not.toContain(forbidden);
    }
  });

  it("SaleForm returns the offline panel before any cart or submit UI renders", () => {
    const src = read("components/sales/SaleForm.tsx");
    const guard = src.indexOf('if (catalog.mode === "offline"');
    const mainReturn = src.lastIndexOf("\n  return (\n");
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(mainReturn);
    expect(src.slice(guard, mainReturn)).toContain("return <OfflineCatalogPanel");
  });

  it("logout clears the offline catalogue in both sign-out paths", () => {
    // SEC-26: both buttons go through prepareSignOut → clearUserDeviceData,
    // which calls clearOfflineCatalog (device-session.ts).
    for (const f of ["components/layout/UserMenu.tsx", "components/layout/MobileBottomNav.tsx"]) {
      const src = read(f);
      expect(src.indexOf("prepareSignOut(")).toBeGreaterThan(-1);
      expect(src.indexOf("prepareSignOut(")).toBeLessThan(src.indexOf("await logoutAction()"));
    }
    expect(read("lib/offline/device-session.ts")).toContain("clearOfflineCatalog()");
  });
});
