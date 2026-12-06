"use client";

import { useEffect } from "react";
import { useSession } from "next-auth/react";
import { identityFromSession } from "@/lib/offline/outbox-core";
import { ACCOUNT_MARKER_KEY, clearUserDeviceData } from "@/lib/offline/device-session";

// Catches the sign-outs no button sees (SEC-26): a session that expired or
// was revoked, a sign-in as someone else in another tab, an admin
// impersonation starting or ending. Rendered by AppShell on every page.
//
//   - A different account than the one last seen on this browser → clear the
//     previous account's data (catalogue, caches, chat, store settings) before
//     anything of the new account is written.
//   - No session while the server is reachable → clear. An offline page load
//     also shows "unauthenticated" (the session request failed), so the
//     session endpoint is asked again first and only an explicit empty answer
//     counts; otherwise the offline catalogue would be wiped exactly when it
//     is needed.

function readMarker(): string | null {
  try {
    return window.localStorage.getItem(ACCOUNT_MARKER_KEY);
  } catch {
    return null;
  }
}

function writeMarker(v: string): void {
  try {
    window.localStorage.setItem(ACCOUNT_MARKER_KEY, v);
  } catch {
    /* storage blocked */
  }
}

async function serverSaysSignedOut(): Promise<boolean> {
  if (typeof navigator !== "undefined" && !navigator.onLine) return false;
  try {
    const res = await fetch("/api/auth/session", { cache: "no-store", credentials: "same-origin" });
    if (!res.ok) return false;
    const body = await res.json().catch(() => undefined);
    return body === null || (typeof body === "object" && body !== null && !("user" in body));
  } catch {
    return false; // unreachable: we cannot tell, keep everything
  }
}

export function AccountGuard() {
  const { data: session, status } = useSession();

  useEffect(() => {
    if (status === "loading") return;
    let cancelled = false;
    void (async () => {
      if (status === "authenticated") {
        const id = identityFromSession(session);
        if (!id) return;
        const key = `${id.tenantId}:${id.userId}:${id.actor}`;
        const prev = readMarker();
        if (prev !== null && prev !== key) await clearUserDeviceData({ tenantId: id.tenantId, userId: id.userId });
        if (!cancelled) writeMarker(key);
        return;
      }
      // unauthenticated
      if (readMarker() === null) return;
      if (await serverSaysSignedOut()) await clearUserDeviceData();
    })();
    return () => {
      cancelled = true;
    };
  }, [session, status]);

  return null;
}
