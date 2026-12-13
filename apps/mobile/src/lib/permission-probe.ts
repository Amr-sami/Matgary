// Permission calls that can never leave a screen spinning.
//
// iOS release builds (TestFlight build 5) showed the scanner stuck on
// "جارٍ فتح الكاميرا…" and the voice button doing nothing: the native
// permission check rejected (or never settled) and the callers swallowed it.
// Every permission check now goes through here: it is bounded by a timeout,
// and a failure comes back as a short readable reason the screen shows.

export class PermissionProbeError extends Error {
  constructor(public readonly reason: string) {
    super(reason);
    this.name = "PermissionProbeError";
  }
}

/** "E_NO_PERMISSIONS Permissions module not found…" → one short line. */
export function describePermissionError(err: unknown): string {
  if (err instanceof PermissionProbeError) return err.reason;
  const e = err as { code?: unknown; message?: unknown } | null;
  const code = typeof e?.code === "string" ? e.code : "";
  const message = typeof e?.message === "string" ? e.message : String(err);
  return `${code} ${message}`.trim().slice(0, 160);
}

/** Resolve the native call, or reject with a TIMEOUT reason after `ms`. */
export function withPermissionTimeout<T>(p: Promise<T>, ms = 5000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new PermissionProbeError(`TIMEOUT after ${ms} ms`)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

interface PermissionLike {
  granted: boolean;
  canAskAgain: boolean;
  status: string;
}

/**
 * Read the current permission and, when the user has never been asked, ask
 * right away (the OS prompt). Both calls are bounded; any failure throws a
 * PermissionProbeError-compatible error the caller turns into a message.
 */
export async function getOrRequestPermission<P extends PermissionLike>(
  get: () => Promise<P>,
  request: () => Promise<P>,
  ms = 5000,
): Promise<P> {
  const current = await withPermissionTimeout(get(), ms);
  if (current.granted || current.status !== "undetermined") return current;
  // The OS prompt waits for the person, so it gets a longer bound.
  return withPermissionTimeout(request(), 120_000);
}
