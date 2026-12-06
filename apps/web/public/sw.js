/* Storo service worker — hand-rolled, no Workbox.
 *
 * Security rules (SEC-07 / SEC-26 / audit informational item):
 *   - /api/* is NEVER intercepted or cached. Authenticated data lives in the
 *     page's own IndexedDB stores (read-only catalogue, outbox), which are
 *     bound to the user + tenant and guarded by lib/offline/snapshot-guard.ts.
 *   - Static build output (/_next/static, fonts, public images, sounds) goes
 *     to a shared cache: it is identical for everyone and holds no data.
 *   - HTML: only the POS shell (SHELL_PATHS) is ever cached, and only into a
 *     PER-ACCOUNT cache named from a hash of tenant + user. The worker learns
 *     the account from the X-Storo-Account header of that same page response
 *     (set by middleware.ts on the request that rendered it — L-D3), keeps
 *     at most one account's pages, and forgets them when a page signs out
 *     (message "storo:sign-out") — the page also deletes the caches directly
 *     (lib/offline/device-session.ts). Offline, a navigation is answered only
 *     from the cache of the account that was signed in last; anything else
 *     gets a data-free offline page. Authenticated HTML is never in a shared
 *     cache, so one user's page can never be served to another.
 *   - Cached prices / stock are never authoritative: the cached POS shows the
 *     read-only catalogue, and every sale is decided by POST /api/sales/cart.
 *
 * Versioning: activation deletes every cache from other versions, including
 * the shared `matgary-v1-pages` cache the previous worker filled.
 */

const VERSION = "storo-v2";
const STATIC_CACHE = `${VERSION}-static`;
const META_CACHE = `${VERSION}-meta`;
const PAGES_PREFIX = `${VERSION}-pages-`;
const IDENTITY_URL = "/__storo/sw-identity";

// The only HTML that may be stored: the POS (offline reload → read-only
// catalogue). Exact paths, no query.
const SHELL_PATHS = ["/sales"];

const STATIC_DIRS = ["/_next/static/", "/fonts/", "/sounds/", "/brand/", "/illustrations/", "/onboarding-tour/"];

function isStaticAsset(url) {
  if (STATIC_DIRS.some((d) => url.pathname.startsWith(d))) return true;
  // Top-level public files only (logo.png, favicon.ico …), never nested
  // routes that merely end in an image extension.
  return /^\/[A-Za-z0-9._-]+\.(?:png|jpg|jpeg|svg|webp|ico|woff2?|ttf)$/.test(url.pathname);
}

/** Per-account page cache name. Must match pageCacheNameFor() in
 *  lib/offline/device-session.ts. */
async function pageCacheName(tenantId, userId) {
  const data = new TextEncoder().encode(`storo-pages:${tenantId}:${userId}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  return `${PAGES_PREFIX}${hex.slice(0, 32)}`;
}

const OFFLINE_HTML = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Storo — offline</title><style>body{font-family:system-ui,sans-serif;background:#f7f7f8;color:#222;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:16px}main{max-width:420px;text-align:center}a{color:#2563eb}</style></head><body><main><h1>لا يوجد اتصال بالإنترنت</h1><p>هذه الصفحة غير متاحة بدون إنترنت. يمكنك فتح <a href="/sales">نقطة البيع</a> لتصفح الأصناف المحفوظة على هذا الجهاز.</p><p dir="ltr">You are offline. This page is not available offline. Open the <a href="/sales">point of sale</a> to browse the catalogue saved on this device.</p></main></body></html>`;

function offlineResponse() {
  return new Response(OFFLINE_HTML, {
    status: 503,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
  });
}

self.addEventListener("install", (event) => {
  // Nothing authenticated is pre-cached (the old worker pre-fetched /sales,
  // /add-product and /inventory with cookies into a shared cache).
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => !k.startsWith(`${VERSION}-`)).map((k) => caches.delete(k)));
      await self.clients.claim();
    })(),
  );
});

async function forgetAccount() {
  const keys = await caches.keys();
  await Promise.all(keys.filter((k) => k.startsWith(PAGES_PREFIX) || k === META_CACHE).map((k) => caches.delete(k)));
}

self.addEventListener("message", (event) => {
  const type = event.data && event.data.type;
  if (type === "storo:sign-out") event.waitUntil(forgetAccount());
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Authenticated data: never touched.
  if (url.pathname.startsWith("/api/")) return;
  if (url.pathname.startsWith("/_next/image")) return;
  if (url.pathname.startsWith("/_next/webpack-hmr") || url.pathname.startsWith("/__nextjs")) return;

  if (isStaticAsset(url)) {
    event.respondWith(cacheFirst(req));
    return;
  }
  if (req.mode === "navigate") {
    event.respondWith(navigate(event, url));
  }
  // Everything else (RSC payloads, data) goes straight to the network.
});

async function cacheFirst(req) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(req);
  if (cached) return cached;
  try {
    const res = await fetch(req);
    if (res && res.ok && res.type === "basic") cache.put(req, res.clone()).catch(() => undefined);
    return res;
  } catch {
    return new Response("offline", { status: 503, statusText: "Offline" });
  }
}

/** The account that rendered this POS shell response, from the response
 *  itself (X-Storo-Account: "<tenantId>:<userId>", set by middleware.ts on
 *  the same request). L-D3: never from a second, separate session lookup,
 *  which could observe a different account than the one that rendered the
 *  page. No / malformed header → null → nothing is stored. */
const ID_RE = /^[A-Za-z0-9-]{1,64}$/;
function accountOf(res) {
  const raw = (res.headers.get("x-storo-account") || "").trim();
  const parts = raw.split(":");
  if (parts.length !== 2 || !ID_RE.test(parts[0]) || !ID_RE.test(parts[1])) return null;
  return { tenantId: parts[0], userId: parts[1] };
}

/** Store a POS shell response under the account that rendered it. */
async function storeForRenderingAccount(path, res) {
  const account = accountOf(res);
  if (!account) return;
  const name = await pageCacheName(account.tenantId, account.userId);
  // At most one account's pages on this browser.
  const keys = await caches.keys();
  await Promise.all(keys.filter((k) => k.startsWith(PAGES_PREFIX) && k !== name).map((k) => caches.delete(k)));
  const cache = await caches.open(name);
  await cache.put(path, res);
  const meta = await caches.open(META_CACHE);
  await meta.put(IDENTITY_URL, new Response(JSON.stringify({ cache: name }), { headers: { "Content-Type": "application/json" } }));
}

async function lastAccountCache() {
  try {
    const meta = await caches.open(META_CACHE);
    const r = await meta.match(IDENTITY_URL);
    if (!r) return null;
    const v = await r.json();
    return v && typeof v.cache === "string" && v.cache.startsWith(PAGES_PREFIX) ? v.cache : null;
  } catch {
    return null;
  }
}

async function navigate(event, url) {
  const isShell = SHELL_PATHS.includes(url.pathname);
  try {
    const res = await fetch(event.request);
    if (
      isShell &&
      res.status === 200 &&
      res.type === "basic" &&
      !res.redirected &&
      (res.headers.get("content-type") || "").includes("text/html")
    ) {
      event.waitUntil(storeForRenderingAccount(url.pathname, res.clone()).catch(() => undefined));
    }
    return res;
  } catch {
    if (isShell) {
      const name = await lastAccountCache();
      if (name && (await caches.has(name))) {
        const cached = await (await caches.open(name)).match(url.pathname);
        if (cached) return cached;
      }
    }
    return offlineResponse();
  }
}
