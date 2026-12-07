/**
 * Customer statement ("كشف حساب العميل") — the parts of the share flow that
 * decide when the button stops spinning. Pure (no Expo imports) so
 * `node --test` can load it.
 *
 * Field report (Android, 2026-12): the spinner never stopped and no file came
 * out; after opening a DIFFERENT customer that customer's button spun too.
 * Three causes, three rules:
 *  1. The share step was awaited to the end. On Android expo-sharing's
 *     promise settles only when the chooser activity returns a result, which
 *     some targets never deliver — so `isPending` could stay true for good.
 *     → `launchShare`: once the sheet has been up for a moment the job is
 *     done; only an early rejection (could not open) is an error.
 *  2. Nothing bounded the work before the sheet (receipt settings fetch,
 *     WebView PDF render, file rename). → `withTimeout` on that part.
 *  3. expo-router keeps the same screen instance when only `[phone]` changes,
 *     and the mutation state lived on the instance. → the busy flag and the
 *     error are tied to the phone they were started for (`statementBusyFor`,
 *     `isForCustomer`), and the screen resets on a phone change.
 */

export class StatementTimeoutError extends Error {
  constructor() {
    super("statement timed out");
    this.name = "StatementTimeoutError";
  }
}

/** Generation budget: settings + HTML → PDF + rename. */
export const STATEMENT_BUILD_TIMEOUT_MS = 30_000;
/** How long the share sheet must stay up before the job counts as handed off. */
export const SHARE_SETTLE_MS = 1_500;

/** Rejects with StatementTimeoutError when `work` has not settled in `ms`. */
export function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new StatementTimeoutError()), ms);
    work.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/**
 * Open the OS share sheet and resolve as soon as it is up: when `share()`
 * settles, or after `settleMs` while it is still open (its promise may never
 * settle on Android). A rejection inside the window is the caller's error; a
 * late one is swallowed (the user is already in the sheet).
 */
export function launchShare(share: () => Promise<void>, settleMs: number = SHARE_SETTLE_MS): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      done = true;
      resolve();
    }, settleMs);
    let p: Promise<void>;
    try {
      p = share();
    } catch (e) {
      clearTimeout(timer);
      reject(e);
      return;
    }
    p.then(
      () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      },
      (e) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/** The slice of a TanStack mutation the button reads. */
export interface StatementMutationView {
  isPending: boolean;
  variables?: string | undefined;
}

/** The button spins only for the customer the running job was started for. */
export function statementBusyFor(m: StatementMutationView, phone: string): boolean {
  return m.isPending && m.variables === phone;
}

/** A finished job's outcome belongs on screen only if it is this customer's. */
export function isForCustomer(startedFor: string | undefined, currentPhone: string): boolean {
  return startedFor !== undefined && startedFor === currentPhone;
}
