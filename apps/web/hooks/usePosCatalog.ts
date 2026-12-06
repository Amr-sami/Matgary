"use client";

import { useEffect, useState } from "react";
import { useProducts } from "@/hooks/useProducts";
import type { Product } from "@/lib/types";
import type { PosSnapshot } from "@/lib/offline/snapshot-shape";
import type { OfflineIdentity, SnapshotVerdict } from "@/lib/offline/snapshot-guard";

/**
 * The POS product list, or — when the authoritative request fails and there
 * is no list in memory (a reload while offline) — the last snapshot this
 * identity may see, read-only (audit 2026-12, final phase — A-5).
 *
 *   live         the server's list (also when a later refetch fails: the
 *                in-memory list stays, as before)
 *   offline      no live list; a valid snapshot is shown for browsing and
 *                search only — never for selling
 *   unavailable  no live list and no usable snapshot (missing, someone
 *                else's, corrupt, expired, or IndexedDB unavailable)
 *   loading      first request still in flight, nothing failed yet
 *
 * While not live it retries every 15 s and on the browser's `online` event;
 * the first successful answer switches back to live.
 */
export type PosCatalog =
  | { mode: "live"; products: Product[] }
  | { mode: "loading" }
  | { mode: "offline"; snapshot: PosSnapshot; syncedAt: number }
  | { mode: "unavailable"; reason: Exclude<SnapshotVerdict, { ok: true }>["reason"] | "checking" };

const RETRY_MS = 15_000;

export function usePosCatalog(liveIdentity: OfflineIdentity | null): PosCatalog {
  const { products, dataUpdatedAt, error, failureCount, refresh } = useProducts();
  const hasLive = dataUpdatedAt > 0;
  const offlineNow = typeof navigator !== "undefined" && navigator.onLine === false;
  const failingNow = !hasLive && (error != null || failureCount > 0 || offlineNow);
  // Sticky until live data arrives: a background retry resets TanStack's
  // failure count while it runs, which must not flip the POS back to the
  // (empty) cart for a moment and remount the offline search.
  const [stuck, setStuck] = useState(false);
  if (failingNow && !stuck) setStuck(true);
  if (hasLive && stuck) setStuck(false);
  const failing = failingNow || (stuck && !hasLive);

  const [verdict, setVerdict] = useState<SnapshotVerdict | null>(null);
  const idKey = liveIdentity ? `${liveIdentity.userId}:${liveIdentity.tenantId}:${liveIdentity.branchId}` : "";

  useEffect(() => {
    if (!failing) return;
    let cancelled = false;
    void (async () => {
      const { readOfflineIdentity, readPosSnapshot } = await import("@/lib/offline/snapshot");
      const identity = liveIdentity ?? readOfflineIdentity();
      const v: SnapshotVerdict = identity ? await readPosSnapshot(identity) : { ok: false, reason: "missing" };
      if (!cancelled) setVerdict(v);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- idKey stands for liveIdentity
  }, [failing, idKey]);

  useEffect(() => {
    if (!failing) return;
    const retry = () => {
      void refresh().catch(() => undefined);
    };
    const timer = setInterval(retry, RETRY_MS);
    window.addEventListener("online", retry);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", retry);
    };
  }, [failing, refresh]);

  if (hasLive) return { mode: "live", products };
  if (!failing) return { mode: "loading" };
  if (verdict?.ok) return { mode: "offline", snapshot: verdict.snapshot, syncedAt: verdict.syncedAt };
  return { mode: "unavailable", reason: verdict ? verdict.reason : "checking" };
}
