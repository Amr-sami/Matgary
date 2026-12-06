/**
 * Audit 2026-12 follow-up (POS bootstrap / full catalogue):
 *
 *  1. The web POS now builds its offline snapshot from the product list it
 *     already loaded instead of downloading /api/pos/bootstrap again. The
 *     snapshot must be exactly what the route used to send — checked here
 *     against a verbatim copy of the route's old inline mapping.
 *  2. /api/products answers 304 only when the client already holds
 *     byte-identical data (SHA-256 of the body), and the client reuses its
 *     in-memory list only on a 304.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { jsonWithEtag } = await import("@/lib/api/etag");
const { buildPosSnapshot } = await import("@/lib/offline/snapshot-shape");
const { fetchProducts, __resetProductsEtag } = await import("@/hooks/useProducts");

import type { CategoryDescriptor, Product } from "@/lib/types";

function product(i: number, over: Partial<Product> = {}): Product {
  return {
    id: `p-${i}`, name: `Product ${i}`, category: `cat-${i % 3}`, gender: "رجالي",
    attributes: i % 4 === 0 ? {} : { gender: "رجالي", size: String(i) },
    brand: i % 2 ? `Brand ${i}` : undefined, quantity: i, price: 10 + i / 4,
    costPrice: 5, lowStockThreshold: 3, sku: i % 5 ? `SKU-${i}` : undefined,
    tags: [], supplierId: null, imageUrl: null,
    createdAt: new Date(1_700_000_000_000 + i), updatedAt: new Date(1_700_000_000_000 + i), ...over,
  };
}
const cats: CategoryDescriptor[] = [
  { id: "cat-0", key: "shoes", label: "أحذية", icon: "👟", position: 0, hasAttributes: true },
  { id: "cat-1", key: "bags", label: "شنط", icon: null, position: 1, hasAttributes: false },
];

/** Verbatim copy of the mapping /api/pos/bootstrap had before this change. */
function oldRouteBody(branch: { id: string; name: string }, fetchedAt: number, products: Product[], categories: CategoryDescriptor[]) {
  return {
    branch: { id: branch.id, name: branch.name },
    fetchedAt,
    products: products.map((p) => ({
      id: p.id, name: p.name, brand: p.brand ?? null, price: p.price, quantity: p.quantity,
      sku: p.sku ?? null, categoryId: p.category, attributes: p.attributes,
    })),
    categories: categories.map((c) => ({ id: c.id, key: c.key, label: c.label, icon: c.icon })),
  };
}

describe("POS snapshot built on the client = the old bootstrap body", () => {
  it("byte-identical JSON for a varied catalogue", () => {
    const ps = Array.from({ length: 500 }, (_, i) => product(i));
    const branch = { id: "b1", name: "الفرع الرئيسي" };
    const a = JSON.stringify(oldRouteBody(branch, 123, ps, cats));
    const b = JSON.stringify(buildPosSnapshot({ branch, fetchedAt: 123, products: ps, categories: cats }));
    expect(b).toBe(a);
  });

  it("the products list carries every field the snapshot needs (it is a strict superset)", () => {
    const p = product(7);
    const snap = buildPosSnapshot({ branch: { id: "b", name: "n" }, fetchedAt: 0, products: [p], categories: [] }).products[0]!;
    expect(snap).toEqual({ id: p.id, name: p.name, brand: p.brand, price: p.price, quantity: p.quantity, sku: p.sku, categoryId: p.category, attributes: p.attributes });
  });
});

describe("jsonWithEtag", () => {
  const req = (inm?: string) => new Request("http://x/api/products", { headers: inm ? { "if-none-match": inm } : {} });

  it("200 with the JSON body, a strong ETag and no-store", async () => {
    const res = jsonWithEtag(req(), { data: [1, 2] });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('{"data":[1,2]}');
    expect(res.headers.get("etag")).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("304 with no body only when the tag matches the exact bytes", async () => {
    const tag = jsonWithEtag(req(), { data: [1, 2] }).headers.get("etag")!;
    const same = jsonWithEtag(req(tag), { data: [1, 2] });
    expect(same.status).toBe(304);
    expect(await same.text()).toBe("");
    // Any change at all — one unit of stock — is a new tag → full 200.
    expect(jsonWithEtag(req(tag), { data: [1, 3] }).status).toBe(200);
    expect(jsonWithEtag(req(`W/${tag}`), { data: [1, 2] }).status).toBe(200);
    expect(jsonWithEtag(req(`"other", ${tag}`), { data: [1, 2] }).status).toBe(304);
  });
});

describe("useProducts fetch: reuses its list only on 304", () => {
  afterEach(() => { vi.unstubAllGlobals(); __resetProductsEtag(); });
  const body = (q: number) => ({ data: [{ ...product(1, { quantity: q }), createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }] });

  it("first load sends no tag; later loads send it; 304 → previous list; 200 → new list", async () => {
    const calls: (string | null)[] = [];
    let next: Response = new Response(JSON.stringify(body(5)), { status: 200, headers: { etag: '"t1"' } });
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init?: RequestInit) => {
      calls.push((init?.headers as Record<string, string> | undefined)?.["if-none-match"] ?? null);
      return next;
    }));
    const first = await fetchProducts(undefined);
    expect(first[0]!.quantity).toBe(5);
    expect(first[0]!.createdAt).toBeInstanceOf(Date);

    next = new Response(null, { status: 304, headers: { etag: '"t1"' } });
    const second = await fetchProducts(first);
    expect(second).toBe(first);

    next = new Response(JSON.stringify(body(4)), { status: 200, headers: { etag: '"t2"' } });
    const third = await fetchProducts(second);
    expect(third[0]!.quantity).toBe(4);
    expect(calls).toEqual([null, '"t1"', '"t1"']);
  });

  it("never sends a tag when it holds no list (cache collected), so a 304 cannot leave it empty", async () => {
    const calls: (string | null)[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init?: RequestInit) => {
      calls.push((init?.headers as Record<string, string> | undefined)?.["if-none-match"] ?? null);
      return new Response(JSON.stringify(body(5)), { status: 200, headers: { etag: '"t1"' } });
    }));
    await fetchProducts(undefined);
    await fetchProducts(undefined);
    expect(calls).toEqual([null, null]);
  });
});
