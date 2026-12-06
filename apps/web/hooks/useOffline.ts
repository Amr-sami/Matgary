"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import {
  OUTBOX_CHANGED_EVENT,
  drainOutbox,
  readQueue,
  type QueueView,
} from "@/lib/offline/outbox";
import { identityFromSession } from "@/lib/offline/outbox-core";

// State for the offline queue UI (components/offline/OfflineQueue.tsx, which
// AppShell renders on every signed-in page — SEC-07).
//
// Drains on mount, on `online`, on tab focus and every 30 s. A drain itself
// asks the server who is signed in and sends only that identity's rows; the
// session from useSession here only decides what the panel DISPLAYS.

const SYNC_POLL_MS = 30_000;
const REFRESH_POLL_MS = 5_000;

const EMPTY: QueueView = { mine: [], legacy: [], otherAccounts: 0 };

export function useOffline() {
  const { data: session, status } = useSession();
  const me = useMemo(() => identityFromSession(session), [session]);
  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator === "undefined" ? true : navigator.onLine,
  );
  const [queue, setQueue] = useState<QueueView>(EMPTY);
  const [syncing, setSyncing] = useState(false);
  const syncingRef = useRef(false);
  const meRef = useRef(me);
  useEffect(() => {
    meRef.current = me;
  }, [me]);

  const refresh = useCallback(async () => {
    try {
      setQueue(await readQueue(meRef.current));
    } catch {
      // IndexedDB unavailable (private mode etc.): nothing queued here.
    }
  }, []);

  const sync = useCallback(async () => {
    if (syncingRef.current) return;
    syncingRef.current = true;
    setSyncing(true);
    try {
      await drainOutbox();
    } catch {
      /* the next tick retries */
    } finally {
      syncingRef.current = false;
      setSyncing(false);
      await refresh();
    }
  }, [refresh]);

  // Re-read when the displayed identity changes (sign-in / account switch).
  useEffect(() => {
    void refresh();
  }, [me, refresh]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (status !== "authenticated") return;
    void sync();

    const onOnline = () => {
      setOnline(true);
      void sync();
    };
    const onOffline = () => setOnline(false);
    const onVisibility = () => {
      if (document.visibilityState === "visible") void sync();
    };
    const onChanged = () => void refresh();

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener(OUTBOX_CHANGED_EVENT, onChanged);
    document.addEventListener("visibilitychange", onVisibility);
    const syncTick = setInterval(() => void sync(), SYNC_POLL_MS);
    const refreshTick = setInterval(() => void refresh(), REFRESH_POLL_MS);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener(OUTBOX_CHANGED_EVENT, onChanged);
      document.removeEventListener("visibilitychange", onVisibility);
      clearInterval(syncTick);
      clearInterval(refreshTick);
    };
  }, [status, sync, refresh]);

  const mineUnsent = queue.mine.filter((r) => r.status !== "synced");
  return {
    online,
    syncing,
    queue,
    /** The signed-in user's rows still waiting to be sent. */
    queueDepth: mineUnsent.filter((r) => r.status === "pending" || r.status === "syncing").length,
    /** Rows the signed-in user must look at (refused, or flagged). */
    failedCount: mineUnsent.filter((r) => r.status === "failed").length,
    attentionCount: mineUnsent.filter((r) => r.status === "pending" && r.attention).length,
    legacyCount: queue.legacy.length,
    otherAccounts: queue.otherAccounts,
    sync,
    refresh,
  };
}
