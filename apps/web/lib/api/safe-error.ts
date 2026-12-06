// Client-safe error responses (audit SEC-24).
//
// Many routes historically answered `{ error: err.message }` so the
// intentional, localised messages thrown by repos ("الكمية غير كافية") reach
// the UI. The same catch also forwarded database / driver / runtime errors —
// drizzle's "Failed query: insert into … params: …" includes SQL and bound
// values (phones, names, amounts). This module separates the two:
//
//   - isInternalError(err): DB (SQLSTATE `code`, drizzle/postgres error
//     names, query text), network and JS runtime errors — never shown.
//   - publicErrorMessage(err, fallback): the message for a deliberate app
//     error, else the generic fallback.
//   - internalErrorResponse(err, event): log the redacted detail server-side
//     and return `{ error: "INTERNAL", requestId }` (500). The request id is
//     the one middleware stamps on `x-request-id`, so support can correlate.
//
// Structured 400 validation bodies are untouched — this is only for catches.

import "server-only";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { logger } from "@/lib/logger";
import { getRequestContext } from "@/lib/request-context";

const SQLSTATE = /^[0-9A-Z]{5}$/;

const INTERNAL_NAMES = new Set([
  "TypeError",
  "ReferenceError",
  "RangeError",
  "SyntaxError",
  "EvalError",
  "URIError",
  "PostgresError",
  "DrizzleError",
  "DrizzleQueryError",
  "TransactionRollbackError",
  "AbortError",
  "TimeoutError",
  "FetchError",
]);

const INTERNAL_MESSAGE =
  /Failed query|\bparams:|\bviolates\b|duplicate key|relation "|column "|syntax error at|deadlock detected|could not serialize|invalid input syntax|out of range for type|null value in column|current transaction is aborted|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|fetch failed|Cannot read prop|is not a function|is not defined|Unexpected token|\binsert into\b|\bdelete from\b/i;

function hasDbCode(e: unknown, depth = 0): boolean {
  if (!e || typeof e !== "object" || depth > 4) return false;
  const code = (e as { code?: unknown }).code;
  if (typeof code === "string" && SQLSTATE.test(code)) return true;
  return hasDbCode((e as { cause?: unknown }).cause, depth + 1);
}

/** True for anything that must never be shown to a client verbatim. */
export function isInternalError(err: unknown): boolean {
  if (!(err instanceof Error)) return true;
  if (INTERNAL_NAMES.has(err.name)) return true;
  if (hasDbCode(err)) return true;
  if (INTERNAL_MESSAGE.test(err.message)) return true;
  const cause = (err as { cause?: unknown }).cause;
  if (cause instanceof Error && INTERNAL_MESSAGE.test(cause.message)) return true;
  // Oversized messages are dumps, not UI strings.
  return err.message.length > 300;
}

/** A deliberate, user-facing app error (plain `Error` with a UI message). */
export function isUserFacingError(err: unknown): err is Error {
  return err instanceof Error && !isInternalError(err);
}

/** The message for a user-facing error, else `fallback`. Internal errors
 *  are logged (redacted) so the cause is not lost. */
export function publicErrorMessage(err: unknown, fallback: string, event = "api.error"): string {
  if (isUserFacingError(err)) return err.message;
  logger.error({ event, err: redactErrorForLog(err) });
  return fallback;
}

/** Log-safe shape of an error: name, SQLSTATE, constraint, and a message
 *  with drizzle's bound `params:` (customer data) cut off. */
export function redactErrorForLog(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) return { type: typeof err };
  const out: Record<string, unknown> = { name: err.name };
  let msg = err.message;
  const p = msg.search(/\bparams:/);
  if (p >= 0) msg = `${msg.slice(0, p)}params: [redacted]`;
  out.message = msg.slice(0, 500);
  let cur: unknown = err;
  for (let i = 0; i < 4 && cur && typeof cur === "object"; i++) {
    const c = cur as { code?: unknown; constraint?: unknown; constraint_name?: unknown; table_name?: unknown };
    if (typeof c.code === "string" && !out.code) out.code = c.code;
    const constraint = c.constraint ?? c.constraint_name;
    if (typeof constraint === "string" && !out.constraint) out.constraint = constraint;
    if (typeof c.table_name === "string" && !out.table) out.table = c.table_name;
    cur = (cur as { cause?: unknown }).cause;
  }
  return out;
}

export function currentRequestId(): string {
  return getRequestContext()?.requestId ?? randomUUID();
}

/** The generic 500 body plus server-side logging. */
export function internalErrorResponse(err: unknown, event: string, extra?: Record<string, unknown>): NextResponse {
  const requestId = currentRequestId();
  logger.error({ event, requestId, ...(extra ?? {}), err: redactErrorForLog(err) });
  return NextResponse.json({ error: "INTERNAL", requestId }, { status: 500 });
}
