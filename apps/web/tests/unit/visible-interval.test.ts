/**
 * Audit 2026-12, W5 — pollers fire on their usual cadence while the tab is
 * visible, send nothing while it is hidden, and refresh once on return if a
 * tick was skipped. Cleanup stops everything.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setVisibleInterval } from "@/lib/visible-interval";

function fakeDocument() {
  const listeners = new Set<() => void>();
  const doc = {
    visibilityState: "visible" as "visible" | "hidden",
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    set(state: "visible" | "hidden") {
      doc.visibilityState = state;
      for (const fn of listeners) fn();
    },
    listenerCount: () => listeners.size,
  };
  return doc;
}

let doc: ReturnType<typeof fakeDocument>;
beforeEach(() => {
  vi.useFakeTimers();
  doc = fakeDocument();
  vi.stubGlobal("document", doc);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("setVisibleInterval", () => {
  it("fires every interval while visible — same cadence as setInterval", () => {
    const fn = vi.fn();
    const stop = setVisibleInterval(fn, 10_000);
    vi.advanceTimersByTime(30_000);
    expect(fn).toHaveBeenCalledTimes(3);
    stop();
  });

  it("sends nothing while hidden, then refreshes once on return", () => {
    const fn = vi.fn();
    const stop = setVisibleInterval(fn, 10_000);
    doc.set("hidden");
    vi.advanceTimersByTime(60_000);
    expect(fn).not.toHaveBeenCalled();
    doc.set("visible");
    expect(fn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10_000);
    expect(fn).toHaveBeenCalledTimes(2);
    stop();
  });

  it("no extra refresh on return when no tick was missed", () => {
    const fn = vi.fn();
    const stop = setVisibleInterval(fn, 10_000);
    doc.set("hidden");
    vi.advanceTimersByTime(3_000);
    doc.set("visible");
    expect(fn).not.toHaveBeenCalled();
    stop();
  });

  it("cleanup stops the timer and the visibility listener", () => {
    const fn = vi.fn();
    const stop = setVisibleInterval(fn, 10_000);
    expect(doc.listenerCount()).toBe(1);
    stop();
    expect(doc.listenerCount()).toBe(0);
    vi.advanceTimersByTime(60_000);
    expect(fn).not.toHaveBeenCalled();
  });
});
