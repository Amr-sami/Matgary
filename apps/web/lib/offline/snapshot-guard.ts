// Whether a stored POS snapshot may be shown, and as what (audit 2026-12,
// final phase — A-5: offline POS search after a reload).
//
// The snapshot is the one buildPosSnapshot writes (snapshot-shape.ts). It is
// shown read-only when the authoritative product request fails, and only
// when ALL of these hold:
//   - it belongs to the identity of the session that is using this browser
//     (same tenant, same branch, same user — rows from before this change
//     carry no user and are never shown);
//   - its shape is intact (anything else = corrupt, never shown);
//   - it is younger than 24 hours (SNAPSHOT_TTL_MS, the existing rule).
// The snapshot carries no cost prices (buildPosSnapshot leaves them out).
// Pure: no IndexedDB, no React — unit-tested on its own.

import type { PosSnapshot, SnapshotProduct } from "./snapshot-shape";

export const SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000;

export interface OfflineIdentity {
  userId: string;
  tenantId: string;
  branchId: string;
}

export type SnapshotVerdict =
  | { ok: true; snapshot: PosSnapshot; syncedAt: number }
  | { ok: false; reason: "missing" | "foreign" | "corrupt" | "expired" | "unavailable" };

export function isIdentity(v: unknown): v is OfflineIdentity {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return [o.userId, o.tenantId, o.branchId].every((x) => typeof x === "string" && x.length > 0);
}

export function sameIdentity(a: OfflineIdentity, b: OfflineIdentity): boolean {
  return a.userId === b.userId && a.tenantId === b.tenantId && a.branchId === b.branchId;
}

function isSnapshotProduct(p: unknown): p is SnapshotProduct {
  if (!p || typeof p !== "object") return false;
  const o = p as Record<string, unknown>;
  return (
    typeof o.id === "string" &&
    typeof o.name === "string" &&
    (o.brand === null || typeof o.brand === "string") &&
    typeof o.price === "number" && Number.isFinite(o.price) &&
    typeof o.quantity === "number" && Number.isFinite(o.quantity) &&
    (o.sku === null || typeof o.sku === "string") &&
    typeof o.categoryId === "string" &&
    (o.attributes === undefined || (typeof o.attributes === "object" && o.attributes !== null))
  );
}

/** Decide what a stored row may be shown as, for this identity, at `now`. */
export function judgeSnapshotRow(row: unknown, identity: OfflineIdentity, now: number): SnapshotVerdict {
  if (row == null) return { ok: false, reason: "missing" };
  if (typeof row !== "object") return { ok: false, reason: "corrupt" };
  const r = row as Record<string, unknown>;
  if (r.tenantId !== identity.tenantId || r.branchId !== identity.branchId || r.userId !== identity.userId) {
    return { ok: false, reason: "foreign" };
  }
  const p = r.payload as Record<string, unknown> | undefined;
  if (
    !p ||
    typeof p !== "object" ||
    !p.branch || typeof p.branch !== "object" ||
    (p.branch as Record<string, unknown>).id !== identity.branchId ||
    !Array.isArray(p.products) ||
    !Array.isArray(p.categories) ||
    typeof r.fetchedAt !== "number" ||
    !Number.isFinite(r.fetchedAt) ||
    !p.products.every(isSnapshotProduct)
  ) {
    return { ok: false, reason: "corrupt" };
  }
  const syncedAt = r.fetchedAt;
  if (syncedAt > now + 5 * 60_000 || now - syncedAt > SNAPSHOT_TTL_MS) return { ok: false, reason: "expired" };
  return { ok: true, snapshot: p as unknown as PosSnapshot, syncedAt };
}

/** Case-insensitive search over the snapshot — the same fields and rule as
 *  the POS product search (name, brand, sku; in-stock only). */
export function searchSnapshot(products: SnapshotProduct[], query: string, limit = 50): SnapshotProduct[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const out: SnapshotProduct[] = [];
  for (const p of products) {
    if (p.quantity <= 0) continue;
    if (
      p.name.toLowerCase().includes(q) ||
      (p.brand ?? "").toLowerCase().includes(q) ||
      (p.sku ?? "").toLowerCase().includes(q)
    ) {
      out.push(p);
      if (out.length >= limit) break;
    }
  }
  return out;
}
