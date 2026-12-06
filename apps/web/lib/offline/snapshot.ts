"use client";

import { getOfflineDb } from "./db";

// Read-side snapshot management. The cashier needs to see the catalog
// even when wifi blinks, so every successful online page load writes a
// fresh copy of `/api/pos/bootstrap` to IndexedDB. The cart UI reads
// from this cache when offline, and from the network with cache-fallback
// otherwise.
//
// Cache key: (tenantId, branchId). Switching branches reads a different
// snapshot — the catalogs are isolated, multi-store style.

import type { PosSnapshot } from "./snapshot-shape";
import {
  SNAPSHOT_TTL_MS, // 24h — useful even after a long offline shift
  isIdentity,
  judgeSnapshotRow,
  sameIdentity,
  type OfflineIdentity,
  type SnapshotVerdict,
} from "./snapshot-guard";
export type { PosSnapshot, SnapshotCategory, SnapshotProduct } from "./snapshot-shape";


function snapshotKey(tenantId: string, branchId: string): string {
  return `${tenantId}:${branchId}`;
}

/** Store a snapshot for (tenant, branch), stamped with the user it was
 *  loaded for. The web POS calls this with a snapshot built from the
 *  product list it already holds (buildPosSnapshot), instead of downloading
 *  the same catalogue a second time. */
export async function writeSnapshot(
  tenantId: string,
  branchId: string,
  payload: PosSnapshot,
  fetchedAt: number = payload.fetchedAt,
  userId?: string,
): Promise<void> {
  const db = getOfflineDb();
  await db.snapshot.put({
    key: snapshotKey(tenantId, branchId),
    tenantId,
    branchId,
    fetchedAt,
    payload,
    ...(userId ? { userId } : {}),
  });
}

// ── Offline reload (audit 2026-12, final phase — A-5) ──────────────────────

const IDENTITY_KEY = "storo:offline-identity:v1";

/** The last signed-in identity on this browser profile, set only while a
 *  live session is present and cleared at logout. Offline, the session
 *  cannot be checked, so this is what decides whose snapshot may show. */
export function readOfflineIdentity(): OfflineIdentity | null {
  try {
    const raw = window.localStorage.getItem(IDENTITY_KEY);
    const v = raw ? JSON.parse(raw) : null;
    return isIdentity(v) ? v : null;
  } catch {
    return null;
  }
}

/** Record the live session's identity. A different user or tenant than the
 *  last one → every snapshot that is not theirs is deleted first. */
export async function rememberOfflineIdentity(identity: OfflineIdentity): Promise<void> {
  const prev = readOfflineIdentity();
  if (!prev || !sameIdentity(prev, identity)) {
    try {
      const db = getOfflineDb();
      const rows = await db.snapshot.toArray();
      const foreign = rows
        .filter((r) => r.tenantId !== identity.tenantId || (r as { userId?: string }).userId !== identity.userId)
        .map((r) => r.key);
      if (foreign.length) await db.snapshot.bulkDelete(foreign);
    } catch {
      // IndexedDB unavailable: nothing stored, nothing to purge.
    }
  }
  try {
    window.localStorage.setItem(IDENTITY_KEY, JSON.stringify(identity));
  } catch {
    // Private mode / storage full: offline reload simply stays unavailable.
  }
}

/** Logout: forget the identity and delete every snapshot (catalogue and
 *  collections). The outbox is left alone — it may hold sales that have not
 *  reached the server yet. */
export async function clearOfflineCatalog(): Promise<void> {
  try {
    window.localStorage.removeItem(IDENTITY_KEY);
  } catch {
    /* ignore */
  }
  try {
    await getOfflineDb().snapshot.clear();
  } catch {
    /* ignore */
  }
}

/** Account switch (SEC-26): delete every snapshot that is not this
 *  account's, and forget an offline identity that names someone else. Unlike
 *  clearOfflineCatalog it never races the new account's own fresh writes. */
export async function purgeForeignSnapshots(tenantId: string, userId: string): Promise<void> {
  const prev = readOfflineIdentity();
  if (prev && (prev.tenantId !== tenantId || prev.userId !== userId)) {
    try {
      window.localStorage.removeItem(IDENTITY_KEY);
    } catch {
      /* ignore */
    }
  }
  try {
    const db = getOfflineDb();
    const rows = await db.snapshot.toArray();
    const foreign = rows
      .filter((r) => r.tenantId !== tenantId || (r as { userId?: string }).userId !== userId)
      .map((r) => r.key);
    if (foreign.length) await db.snapshot.bulkDelete(foreign);
  } catch {
    /* IndexedDB unavailable */
  }
}

/** The snapshot this identity may see right now, or why there is none. */
export async function readPosSnapshot(identity: OfflineIdentity, now = Date.now()): Promise<SnapshotVerdict> {
  try {
    const row = await getOfflineDb().snapshot.get(snapshotKey(identity.tenantId, identity.branchId));
    return judgeSnapshotRow(row ?? null, identity, now);
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

/**
 * Pull the snapshot from the server and write it to IndexedDB. Throws on
 * network/HTTP failure so the caller knows to fall back to whatever's
 * already cached. (No longer called by the web POS — see writeSnapshot.)
 */
export async function refreshSnapshot(
  tenantId: string,
  branchId: string,
): Promise<PosSnapshot> {
  const res = await fetch("/api/pos/bootstrap", { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`bootstrap failed (${res.status})`);
  }
  const payload = (await res.json()) as PosSnapshot;
  await writeSnapshot(tenantId, branchId, payload, Date.now());
  return payload;
}

/** Read whatever's cached for (tenant, branch). Null if nothing yet. */
export async function readSnapshot(
  tenantId: string,
  branchId: string,
): Promise<PosSnapshot | null> {
  const db = getOfflineDb();
  const row = await db.snapshot.get(snapshotKey(tenantId, branchId));
  return row ? (row.payload as PosSnapshot) : null;
}

/**
 * Locally decrement a snapshot product's quantity. Used the moment the
 * cashier rings up an offline sale so the stock display + the next
 * cart line reflect the cart-induced shortage before the server learns.
 *
 * Best-effort: if the snapshot is missing the product (catalog edited
 * since last bootstrap) we just no-op — the server is the source of
 * truth and will reject the sync if the product genuinely doesn't exist.
 */
export async function decrementSnapshotStock(
  tenantId: string,
  branchId: string,
  productId: string,
  delta: number,
): Promise<void> {
  const db = getOfflineDb();
  const key = snapshotKey(tenantId, branchId);
  const row = await db.snapshot.get(key);
  if (!row) return;
  const payload = row.payload as PosSnapshot;
  const product = payload.products.find((p) => p.id === productId);
  if (!product) return;
  product.quantity = Math.max(0, product.quantity - delta);
  await db.snapshot.put({ ...row, payload });
}

/** Snapshot is "stale" after 24h — caller can decide whether to refuse
 *  offline operation or proceed with a warning. */
export function isStale(snapshot: PosSnapshot): boolean {
  return Date.now() - snapshot.fetchedAt > SNAPSHOT_TTL_MS;
}

// ---------------------------------------------------------------------------
// Digital collections (doc 15 spec 12 §4.4): the POS reads the receiving
// accounts and the collections config offline from the same `snapshot` table.
// Keys are free strings (db.ts `&key`), so `collections-<kind>:<tenant>:<branch>`
// needs no Dexie version bump and never collides with `<tenant>:<branch>`.
// Best-effort: every Dexie error is swallowed (a private window, a blocked
// IndexedDB) — the caller simply has no cache.
// ---------------------------------------------------------------------------

export type CollectionsSnapshotKind = "accounts" | "config";

function collectionsSnapshotKey(kind: CollectionsSnapshotKind, tenantId: string, branchId: string): string {
  return `collections-${kind}:${tenantId}:${branchId}`;
}

export async function writeCollectionsSnapshot(
  kind: CollectionsSnapshotKind,
  tenantId: string,
  branchId: string,
  payload: unknown,
): Promise<void> {
  try {
    const db = getOfflineDb();
    await db.snapshot.put({
      key: collectionsSnapshotKey(kind, tenantId, branchId),
      tenantId,
      branchId,
      fetchedAt: Date.now(),
      payload,
    });
  } catch {
    // best-effort
  }
}

export async function readCollectionsSnapshot<T = unknown>(
  kind: CollectionsSnapshotKind,
  tenantId: string,
  branchId: string,
): Promise<T | null> {
  try {
    const db = getOfflineDb();
    const row = await db.snapshot.get(collectionsSnapshotKey(kind, tenantId, branchId));
    return row ? (row.payload as T) : null;
  } catch {
    return null;
  }
}
