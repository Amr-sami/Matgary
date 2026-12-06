// Digital collections — error copy lookup shared by the web dialogs and the
// settle modal (doc 15 spec 12 §4.6, §4.7). A server `error` code found in one
// of the tables (in order) gives that text; anything else the fallback. The
// server's raw `detail` is never shown.

import { CollectionsApiError } from "@/lib/api/collections";

export function errorCode(e: unknown): string | null {
  if (e instanceof CollectionsApiError) return e.code;
  return null;
}

/** The server's localised validation `message` carried by an error (the
 *  shared VALIDATION_ERROR / INVALID_JSON contract), if any. */
export function serverMessageOf(e: unknown): string | undefined {
  if (e instanceof CollectionsApiError) return e.serverMessage;
  return undefined;
}

export function errorCopy(
  code: string | null | undefined,
  tables: ReadonlyArray<Record<string, string> | undefined>,
  fallback: string,
  /** Shown for VALIDATION_ERROR / INVALID_JSON instead of the fallback. */
  serverMessage?: string,
): string {
  if ((code === "VALIDATION_ERROR" || code === "INVALID_JSON") && serverMessage) return serverMessage;
  if (!code) return serverMessage ?? fallback;
  for (const t of tables) {
    const v = t?.[code];
    if (typeof v === "string" && v.length > 0) return v;
  }
  // A code the tables don't know (INVALID_REQUEST answered with fields[])
  // → the server's localised validation message beats a generic fallback.
  return serverMessage ?? fallback;
}
