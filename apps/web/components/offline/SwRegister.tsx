"use client";

import { useEffect } from "react";

// Mounted by components/layout/AppShell.tsx on every signed-in page (it used
// to sit in Header, which nothing rendered — so no worker ever registered). Idempotent: registering
// the same worker twice is a no-op. Skipped in dev (HMR + service workers
// don't mix without a fight). The worker file lives at /public/sw.js so
// the browser can fetch it from the root scope.

export function SwRegister() {
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!("serviceWorker" in navigator)) return;
    // Only register in production builds. Dev's HMR pipeline conflicts
    // with the SW's network-first cache and shows confusing stale pages.
    if (process.env.NODE_ENV !== "production") return;

    const onLoad = () => {
      navigator.serviceWorker
        // updateViaCache "none": a changed worker (e.g. the storo-v2 one that
        // drops the old shared page cache) is picked up on the next load.
        .register("/sw.js", { scope: "/", updateViaCache: "none" })
        .catch((err) => {
          console.warn("[sw] registration failed:", err);
        });
    };
    if (document.readyState === "complete") onLoad();
    else window.addEventListener("load", onLoad, { once: true });

    return () => window.removeEventListener("load", onLoad);
  }, []);

  return null;
}
