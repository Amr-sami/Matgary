"use client";

// Duplicate-submit prevention. `pending` disables the button; the ref closes
// the gap before React re-renders (two clicks in the same tick, Enter + click).

import { useCallback, useRef, useState } from "react";

export interface SubmitLock {
  /** Runs `fn` unless a run is already in flight; returns undefined if skipped. */
  run<T>(fn: () => Promise<T>): Promise<T | undefined>;
  isLocked(): boolean;
}

/** Framework-free lock (tests, non-React callers). */
export function createSubmitLock(onChange?: (pending: boolean) => void): SubmitLock {
  let locked = false;
  return {
    async run<T>(fn: () => Promise<T>): Promise<T | undefined> {
      if (locked) return undefined;
      locked = true;
      onChange?.(true);
      try {
        return await fn();
      } finally {
        locked = false;
        onChange?.(false);
      }
    },
    isLocked: () => locked,
  };
}

export function useSubmitLock(): { pending: boolean; run: SubmitLock["run"] } {
  const [pending, setPending] = useState(false);
  const lockRef = useRef<SubmitLock | null>(null);
  if (lockRef.current === null) lockRef.current = createSubmitLock(setPending);
  const run = useCallback<SubmitLock["run"]>((fn) => lockRef.current!.run(fn), []);
  return { pending, run };
}
