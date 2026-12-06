/**
 * setInterval that only fires while the page is visible (audit 2026-12, W5).
 *
 * Several screens polled every 8–60 s even in a background tab, where nobody
 * can see the result. This keeps the exact cadence while the tab is visible,
 * sends nothing while it is hidden, and — if at least one tick was skipped —
 * fires once as soon as the tab becomes visible again, so what the user sees
 * on return is never staler than before. Returns a cleanup function.
 */
export function setVisibleInterval(fn: () => void, ms: number): () => void {
  let missed = false;
  const tick = () => {
    if (typeof document !== "undefined" && document.visibilityState !== "visible") {
      missed = true;
      return;
    }
    fn();
  };
  const onVisibility = () => {
    if (document.visibilityState === "visible" && missed) {
      missed = false;
      fn();
    }
  };
  const handle = setInterval(tick, ms);
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
  return () => {
    clearInterval(handle);
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
  };
}
