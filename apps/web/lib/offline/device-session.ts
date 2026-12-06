"use client";

// Shared-device clean-up (SEC-26). ONE function every sign-out path calls —
// UserMenu, MobileBottomNav, the service-paused screen, impersonation exit,
// demo exit, the admin shells, an expired / revoked session noticed by
// AccountGuard, and an account switch — so nothing that belongs to the
// person leaving is left for the next person on this browser.
//
// Removed:
//   - the offline product catalogue + collections snapshots and the offline
//     identity (lib/offline/snapshot.ts clearOfflineCatalog);
//   - per-user page caches of the service worker (and the worker is told to
//     forget whose they were); the legacy shared `matgary-v1-pages` cache;
//   - localStorage that belongs to an account or store: `branches:v1`,
//     `shop:settings:v1`, every `ai-chat:*` key (chat history and
//     conversation ids), the account marker;
//   - synced outbox rows (nothing left to send; their payload is already
//     stripped, this removes the invoice ids too).
//
// Kept on purpose: UNSENT outbox rows. They are sales a customer already paid
// for. They stay bound to the account that rang them up (SEC-07), are never
// sent under anyone else, and the next user only sees "N sales from another
// account are waiting" — no content. They leave the device when their own
// account signs in again (sync → payload dropped) or discards them. The
// sign-out buttons warn the leaving user first (confirmUnsentBeforeSignOut).
//
// Kept: harmless UI flags (sidebar collapsed, dismissed broadcasts keyed by
// user id, sale-alert dedupe ids).

import { clearOfflineCatalog, purgeForeignSnapshots } from "./snapshot";
import { bumpSessionEpoch, fetchCurrentIdentity, purgeSyncedRows, unsentCountFor } from "./outbox";

/** Marker of the account last seen signed in on this browser:
 *  `${tenantId}:${userId}:${actor}`. AccountGuard compares against it. */
export const ACCOUNT_MARKER_KEY = "storo:account:v1";

/** localStorage keys removed on every sign-out / account switch. */
export const USER_SCOPED_LOCAL_KEYS = ["branches:v1", "shop:settings:v1", ACCOUNT_MARKER_KEY] as const;
/** Prefixes of user-scoped localStorage keys removed on sign-out. */
export const USER_SCOPED_LOCAL_PREFIXES = ["ai-chat:"] as const;

/** Cache Storage names that may hold an account's pages. Static assets
 *  (`storo-v2-static`) are public build output and are kept. */
export function isUserScopedCacheName(name: string): boolean {
  return name.startsWith("storo-v2-pages") || name === "storo-v2-meta" || name.startsWith("matgary-v1-pages");
}

function clearLocalStorage(): void {
  let ls: Storage;
  try {
    ls = window.localStorage;
  } catch {
    return;
  }
  try {
    for (const k of USER_SCOPED_LOCAL_KEYS) ls.removeItem(k);
    const doomed: string[] = [];
    for (let i = 0; i < ls.length; i++) {
      const k = ls.key(i);
      if (k && USER_SCOPED_LOCAL_PREFIXES.some((p) => k.startsWith(p))) doomed.push(k);
    }
    for (const k of doomed) ls.removeItem(k);
  } catch {
    /* storage blocked */
  }
}

/** Name of the service worker's page cache for one account. MUST match
 *  `pageCacheName()` in public/sw.js (tests/unit/sw-cache-rules.test.ts
 *  checks both against the same vector). */
export async function pageCacheNameFor(tenantId: string, userId: string): Promise<string> {
  const data = new TextEncoder().encode(`storo-pages:${tenantId}:${userId}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  return `storo-v2-pages-${hex.slice(0, 32)}`;
}

/** Delete the service worker's per-user page caches (all of them, or all
 *  but `keep`) and, on a real sign-out, tell it to forget whose they were. */
export async function clearServiceWorkerUserCaches(keep?: string): Promise<void> {
  if (!keep) {
    try {
      navigator.serviceWorker?.controller?.postMessage({ type: "storo:sign-out" });
    } catch {
      /* no worker */
    }
  }
  try {
    if (typeof caches === "undefined") return;
    const names = await caches.keys();
    await Promise.all(
      names
        .filter((n) => isUserScopedCacheName(n) && n !== keep && !(keep && n === "storo-v2-meta"))
        .map((n) => caches.delete(n)),
    );
  } catch {
    /* Cache Storage unavailable */
  }
}

let running: Promise<void> | null = null;

/** Remove everything on this browser that belongs to the account that is
 *  leaving. Idempotent; never throws; safe to call when nothing is stored.
 *  `nextAccount` (account switch noticed after the new account is already
 *  signed in): the catalogue purge keeps that account's own snapshot, which
 *  its POS may be writing at this very moment. */
export function clearUserDeviceData(nextAccount?: { tenantId: string; userId: string }): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (running) return running;
  running = (async () => {
    bumpSessionEpoch(); // a drain in any tab stops before its next row
    clearLocalStorage();
    await Promise.all([
      nextAccount ? purgeForeignSnapshots(nextAccount.tenantId, nextAccount.userId) : clearOfflineCatalog(),
      purgeSyncedRows(),
      nextAccount
        ? pageCacheNameFor(nextAccount.tenantId, nextAccount.userId)
            .then((keep) => clearServiceWorkerUserCaches(keep))
            .catch(() => clearServiceWorkerUserCaches())
        : clearServiceWorkerUserCaches(),
    ]);
  })().finally(() => {
    running = null;
  });
  return running;
}

/**
 * Before an explicit sign-out: if the signed-in user still has sales that
 * have not reached the server, say so and let them cancel. Returns true to
 * go ahead. (They are kept either way — this is about not walking away from
 * them unknowingly.)
 */
export async function confirmUnsentBeforeSignOut(locale: string): Promise<boolean> {
  try {
    const me = await fetchCurrentIdentity();
    if (!me) return true;
    const n = await unsentCountFor(me);
    if (n === 0) return true;
    const msg =
      locale === "en"
        ? `${n} sale(s) from your account have not been sent to the server yet. They stay on this device and will be sent when you sign in here again. Sign out anyway?`
        : `${n} من مبيعاتك لم تُرسل إلى الخادم بعد. ستبقى على هذا الجهاز وتُرسل عندما تسجّل الدخول هنا مرة أخرى. هل تريد تسجيل الخروج؟`;
    return window.confirm(msg);
  } catch {
    return true;
  }
}

/** Everything an explicit sign-out button does before ending the session:
 *  warn about the user's own unsent sales (they may cancel → false), then
 *  clear this account's data from the browser. Never throws. */
export async function prepareSignOut(locale: string): Promise<boolean> {
  if (!(await confirmUnsentBeforeSignOut(locale))) return false;
  await clearUserDeviceData().catch(() => undefined);
  return true;
}
