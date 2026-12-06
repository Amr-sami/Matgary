/**
 * Service worker cache rules + where the worker / offline queue are mounted
 * (SEC-07, SEC-26, audit informational: "the service worker is never
 * registered"; "its HTML cache would serve one user's page to another").
 *
 * public/sw.js is executed in a vm sandbox with an in-memory Cache Storage,
 * a scripted network and a scripted /api/auth/session.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { webcrypto } from "node:crypto";

const ROOT = path.resolve(__dirname, "../..");
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), "utf8");
const SW_SRC = read("public/sw.js");

class MemCache {
  map = new Map<string, Response>();
  key(req: Request | string): string {
    const u = typeof req === "string" ? req : req.url;
    return new URL(u, "https://shop.test").pathname + (typeof req === "string" ? "" : new URL(u).search);
  }
  async match(req: Request | string) {
    const r = this.map.get(this.key(req));
    return r ? r.clone() : undefined;
  }
  async put(req: Request | string, res: Response) {
    this.map.set(this.key(req), res.clone());
  }
  async keys() {
    return [...this.map.keys()];
  }
}

function makeSw(opts: { network: (req: Request) => Promise<Response>; session: () => unknown; untagged?: boolean }) {
  const stores = new Map<string, MemCache>();
  const caches = {
    open: async (n: string) => {
      if (!stores.has(n)) stores.set(n, new MemCache());
      return stores.get(n)!;
    },
    has: async (n: string) => stores.has(n),
    delete: async (n: string) => stores.delete(n),
    keys: async () => [...stores.keys()],
  };
  const listeners: Record<string, (e: unknown) => void> = {};
  let online = true;
  const fetchImpl = async (input: Request | string) => {
    const req = typeof input === "string" ? new Request(new URL(input, "https://shop.test")) : input;
    if (!online) throw new TypeError("Failed to fetch");
    if (new URL(req.url).pathname === "/api/auth/session") {
      return new Response(JSON.stringify(opts.session()), { headers: { "content-type": "application/json" } });
    }
    const res = await opts.network(req);
    // middleware.ts (L-D3): the POS shell response names the account that
    // rendered it — the session as of THIS request.
    const u = (opts.session() as { user?: { id?: string; tenantId?: string } } | null)?.user;
    if (!opts.untagged && new URL(req.url).pathname === "/sales" && u?.id && u?.tenantId && !res.headers.has("x-storo-account")) {
      try {
        res.headers.set("X-Storo-Account", `${u.tenantId}:${u.id}`);
      } catch {
        /* immutable headers: leave as is */
      }
    }
    return res;
  };
  const self = {
    location: { origin: "https://shop.test" },
    addEventListener: (t: string, fn: (e: unknown) => void) => {
      listeners[t] = fn;
    },
    skipWaiting: async () => undefined,
    clients: { claim: async () => undefined },
  };
  const ctx = vm.createContext({
    self,
    caches,
    fetch: fetchImpl,
    crypto: webcrypto,
    TextEncoder,
    Response,
    Request,
    URL,
    console,
  });
  vm.runInContext(SW_SRC, ctx);

  /** Dispatch a fetch event; returns the response or null (not handled). */
  async function dispatch(url: string, init: { mode?: string; method?: string } = {}) {
    const req = new Request(`https://shop.test${url}`, { method: init.method ?? "GET" });
    Object.defineProperty(req, "mode", { value: init.mode ?? "cors" });
    let responded = null as Promise<Response> | null;
    const waits: Promise<unknown>[] = [];
    listeners.fetch({
      request: req,
      respondWith: (p: Promise<Response>) => {
        responded = p;
      },
      waitUntil: (p: Promise<unknown>) => waits.push(p),
    });
    if (!responded) return null;
    const res: Response = await (responded as Promise<Response>);
    await Promise.all(waits);
    return res;
  }
  async function message(data: unknown) {
    const waits: Promise<unknown>[] = [];
    listeners.message({ data, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
  }
  async function activate() {
    const waits: Promise<unknown>[] = [];
    listeners.activate({ waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
  }
  return {
    stores,
    dispatch,
    message,
    activate,
    setOnline: (v: boolean) => {
      online = v;
    },
  };
}

/** A same-origin network response, as a browser fetch would report it. */
function basic(r: Response): Response {
  Object.defineProperty(r, "type", { value: "basic" });
  return r;
}
const html = (body: string) =>
  basic(new Response(`<html>${body}</html>`, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }));

describe("service worker cache rules", () => {
  it("never intercepts /api/* (authenticated data is never cached)", async () => {
    const sw = makeSw({ network: async () => new Response("{}"), session: () => ({}) });
    expect(await sw.dispatch("/api/products")).toBeNull();
    expect(await sw.dispatch("/api/products/x/image.png")).toBeNull();
    expect(await sw.dispatch("/api/sales/cart", { method: "POST" })).toBeNull();
    expect(await sw.dispatch("/_next/image?url=%2Fapi%2Fx.png")).toBeNull();
    expect([...sw.stores.keys()]).toEqual([]);
  });

  it("caches static build output in the shared static cache", async () => {
    const sw = makeSw({ network: async () => basic(new Response("js", { status: 200 })), session: () => ({}) });
    await sw.dispatch("/_next/static/chunks/app.js");
    await new Promise((r) => setTimeout(r, 0));
    expect([...sw.stores.keys()]).toEqual(["storo-v2-static"]);
    expect(await sw.stores.get("storo-v2-static")!.keys()).toEqual(["/_next/static/chunks/app.js"]);
  });

  it("never caches HTML other than the POS shell, and never without a signed-in account", async () => {
    let session: unknown = {};
    const sw = makeSw({ network: async () => html("page"), session: () => session });
    await sw.dispatch("/inventory", { mode: "navigate" });
    await sw.dispatch("/customers", { mode: "navigate" });
    await sw.dispatch("/sales", { mode: "navigate" }); // signed out → not stored
    expect([...sw.stores.keys()].filter((k) => k.includes("pages"))).toEqual([]);
    session = { user: { id: "uA", tenantId: "T1" } };
    await sw.dispatch("/sales", { mode: "navigate" });
    const pages = [...sw.stores.keys()].filter((k) => k.startsWith("storo-v2-pages-"));
    expect(pages).toHaveLength(1);
  });

  it("per-account page cache: user B never gets user A's cached page offline, and A's cache is dropped", async () => {
    let session: unknown = { user: { id: "uA", tenantId: "T1" } };
    let page = "A-page";
    const sw = makeSw({ network: async () => html(page), session: () => session });
    await sw.dispatch("/sales", { mode: "navigate" });
    const aCache = [...sw.stores.keys()].find((k) => k.startsWith("storo-v2-pages-"))!;

    session = { user: { id: "uB", tenantId: "T1" } };
    page = "B-page";
    await sw.dispatch("/sales", { mode: "navigate" });
    const pages = [...sw.stores.keys()].filter((k) => k.startsWith("storo-v2-pages-"));
    expect(pages).toHaveLength(1);
    expect(pages[0]).not.toBe(aCache);

    sw.setOnline(false);
    const offline = await sw.dispatch("/sales", { mode: "navigate" });
    expect(await offline!.text()).toContain("B-page");
  });

  it("offline: the POS shell comes from the signed-in account's cache; other pages get a data-free offline page", async () => {
    const sw = makeSw({ network: async () => html("POS for A"), session: () => ({ user: { id: "uA", tenantId: "T1" } }) });
    await sw.dispatch("/sales", { mode: "navigate" });
    sw.setOnline(false);
    expect(await (await sw.dispatch("/sales", { mode: "navigate" }))!.text()).toContain("POS for A");
    const other = await sw.dispatch("/inventory", { mode: "navigate" });
    expect(other!.status).toBe(503);
    expect(await other!.text()).not.toContain("POS for A");
  });

  it("sign-out message forgets the account: offline, nothing of theirs is served", async () => {
    const sw = makeSw({ network: async () => html("POS for A"), session: () => ({ user: { id: "uA", tenantId: "T1" } }) });
    await sw.dispatch("/sales", { mode: "navigate" });
    await sw.message({ type: "storo:sign-out" });
    expect([...sw.stores.keys()].filter((k) => k.includes("pages") || k.includes("meta"))).toEqual([]);
    sw.setOnline(false);
    const res = await sw.dispatch("/sales", { mode: "navigate" });
    expect(res!.status).toBe(503);
    expect(await res!.text()).not.toContain("POS for A");
  });

  it("redirects (e.g. to /login) are never cached as the POS", async () => {
    const sw = makeSw({
      network: async () => {
        const r = html("login");
        Object.defineProperty(r, "redirected", { value: true });
        return r;
      },
      session: () => ({ user: { id: "uA", tenantId: "T1" } }),
    });
    await sw.dispatch("/sales", { mode: "navigate" });
    expect([...sw.stores.keys()].filter((k) => k.includes("pages"))).toEqual([]);
  });

  it("L-D3: the page is filed under the account that rendered it, even if the session changes right after", async () => {
    let session: unknown = { user: { id: "uA", tenantId: "T1" } };
    const sw = makeSw({
      network: async () => {
        const r = html("POS for A");
        // The account switches in another tab while this response is in flight.
        session = { user: { id: "uB", tenantId: "T1" } };
        return r;
      },
      session: () => session,
      untagged: true,
    });
    // untagged harness: tag explicitly as middleware would have for A.
    const swTagged = makeSw({
      network: async () => {
        const r = html("POS for A");
        r.headers.set("X-Storo-Account", "T1:uA");
        session = { user: { id: "uB", tenantId: "T1" } };
        return r;
      },
      session: () => session,
    });
    await swTagged.dispatch("/sales", { mode: "navigate" });
    const nameFor = async (t: string, u: string) =>
      `storo-v2-pages-${Buffer.from(await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(`storo-pages:${t}:${u}`))).toString("hex").slice(0, 32)}`;
    expect(swTagged.stores.has(await nameFor("T1", "uA"))).toBe(true);
    expect(swTagged.stores.has(await nameFor("T1", "uB"))).toBe(false);
    // No account header on the response → nothing is stored at all.
    session = { user: { id: "uA", tenantId: "T1" } };
    await sw.dispatch("/sales", { mode: "navigate" });
    expect([...sw.stores.keys()].filter((k) => k.includes("pages"))).toEqual([]);
  });

  it("L-D3: the worker no longer asks /api/auth/session; middleware tags /sales", () => {
    expect(SW_SRC).not.toContain("/api/auth/session\"");
    expect(SW_SRC).not.toMatch(/fetch\("\/api\/auth\/session"/);
    expect(read("middleware.ts")).toMatch(/pathname === "\/sales"[\s\S]{0,120}X-Storo-Account/);
  });

  it("activation deletes the old shared `matgary-v1-*` caches", async () => {
    const sw = makeSw({ network: async () => html("x"), session: () => ({}) });
    sw.stores.set("matgary-v1-pages", new MemCache());
    sw.stores.set("matgary-v1-static", new MemCache());
    await sw.activate();
    expect([...sw.stores.keys()].filter((k) => k.startsWith("matgary-v1"))).toEqual([]);
  });

  it("nothing authenticated is pre-cached on install", () => {
    expect(SW_SRC).not.toMatch(/PRE_CACHE_PATHS/);
    expect(SW_SRC).not.toMatch(/credentials:\s*"include"/);
  });

  it("page cache name matches the page-side helper", async () => {
    // Same derivation as lib/offline/device-session.ts pageCacheNameFor.
    const data = new TextEncoder().encode("storo-pages:T1:uA");
    const hex = Buffer.from(await webcrypto.subtle.digest("SHA-256", data)).toString("hex").slice(0, 32);
    const sw = makeSw({ network: async () => html("x"), session: () => ({ user: { id: "uA", tenantId: "T1" } }) });
    await sw.dispatch("/sales", { mode: "navigate" });
    expect(sw.stores.has(`storo-v2-pages-${hex}`)).toBe(true);
    expect(read("lib/offline/device-session.ts")).toContain("storo-pages:${tenantId}:${userId}");
  });
});

describe("offline UI is mounted where it renders (source guards)", () => {
  it("AppShell renders the SW registration, the account guard and the queue", () => {
    const src = read("components/layout/AppShell.tsx");
    expect(src).toMatch(/<SwRegister\s*\/>/);
    expect(src).toMatch(/<AccountGuard\s*\/>/);
    expect(src).toMatch(/<OfflineIndicator\s*\/>/);
  });

  it("the queue is no longer parked in the unrendered Header", () => {
    const src = read("components/layout/Header.tsx");
    expect(src).not.toContain("<SwRegister");
    expect(src).not.toContain("<OfflineIndicator");
    // And Header is still not rendered anywhere.
    expect(read("components/layout/AppShell.tsx")).not.toContain("<Header");
  });

  it("SwRegister registers /sw.js at the root scope", () => {
    const src = read("components/offline/SwRegister.tsx");
    expect(src).toContain('register("/sw.js", { scope: "/"');
  });

  it("every sign-out path clears this account's device data (SEC-26)", () => {
    const paths: Array<[string, string]> = [
      ["components/layout/UserMenu.tsx", "prepareSignOut("],
      ["components/layout/MobileBottomNav.tsx", "prepareSignOut("],
      ["app/service-paused/ServicePausedClient.tsx", "clearUserDeviceData("],
      ["components/broadcasts/ImpersonationBanner.tsx", "clearUserDeviceData("],
      ["components/layout/DemoBanner.tsx", "clearUserDeviceData("],
      ["components/admin/ItShell.tsx", "clearUserDeviceData("],
      ["components/admin/AdminShell.tsx", "clearUserDeviceData("],
      ["hooks/useBranches.ts", "clearUserDeviceData("],
      ["components/offline/AccountGuard.tsx", "clearUserDeviceData("],
    ];
    for (const [f, needle] of paths) expect(read(f), f).toContain(needle);
    expect(read("app/[lang]/(auth)/login/page.tsx")).toContain("<AccountGuard />");
    const ds = read("lib/offline/device-session.ts");
    for (const k of ['"branches:v1"', '"shop:settings:v1"', '"ai-chat:"', "clearOfflineCatalog", "purgeSyncedRows", "caches.delete"]) {
      expect(ds).toContain(k);
    }
  });

  it("the POS no longer drains on its own; the queue is drained by the shell-wide hook", () => {
    expect(read("components/sales/SaleForm.tsx")).not.toContain("useOffline()");
    expect(read("components/offline/OfflineIndicator.tsx")).toContain("useOffline()");
  });
});
