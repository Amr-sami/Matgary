/**
 * Duplicate-submit guard. A Button with `loading` is disabled only after the
 * next render; two taps inside one frame (or a double tap on a slow device)
 * reach onPress twice before `isPending` flips. This flag flips
 * synchronously, so the second call is dropped until the first settles.
 * Existing idempotency keys stay as they are — this is the client half.
 *
 * Pure (no React) so it is node-testable; `useSingleFlight` wraps it.
 */
export type SingleFlight = <T>(fn: () => Promise<T> | T) => Promise<T | undefined>;

export function createSingleFlight(): SingleFlight & { readonly busy: boolean } {
  let busy = false;
  const run = (async <T,>(fn: () => Promise<T> | T): Promise<T | undefined> => {
    if (busy) return undefined;
    busy = true;
    try {
      return await fn();
    } catch {
      // The action's own onError (mutation) has already shown the failure.
      return undefined;
    } finally {
      busy = false;
    }
  }) as SingleFlight & { readonly busy: boolean };
  Object.defineProperty(run, "busy", { get: () => busy });
  return run;
}
