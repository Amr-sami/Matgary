// Reading a failed API answer on the web.
//
// The server's validation contract (lib/api/validation.ts):
//   400 { error: "VALIDATION_ERROR", message, fields: [{ path, code, min?, max?, decimals? }] }
//   400 { error: "INVALID_JSON", message }
// Older routes still answer { error: "<CODE or text>" }. Forms must never show
// "VALIDATION_ERROR" to a person: they show `message` (already localised by
// the server) or map `fields[]` back onto their own inputs.

import type { Locale } from "@/lib/i18n/config";
import { validationText, type ValidationDict, type ValidationIssue } from "./messages";

export interface ApiFieldIssue extends ValidationIssue {
  path: string;
}

export interface ApiErrorBody {
  error?: unknown;
  message?: unknown;
  fields?: unknown;
}

const CONTRACT_CODES = new Set(["VALIDATION_ERROR", "INVALID_JSON"]);

function asBody(body: unknown): ApiErrorBody {
  return body && typeof body === "object" ? (body as ApiErrorBody) : {};
}

/** True when the body is the shared validation contract. */
export function isValidationBody(body: unknown): boolean {
  const b = asBody(body);
  return typeof b.error === "string" && CONTRACT_CODES.has(b.error);
}

/** The server's error code (`error`), or null. */
export function apiErrorCode(body: unknown): string | null {
  const b = asBody(body);
  return typeof b.error === "string" && b.error ? b.error : null;
}

/** Field issues from a VALIDATION_ERROR body (empty for anything else). */
export function apiFieldIssues(body: unknown): ApiFieldIssue[] {
  const b = asBody(body);
  if (!Array.isArray(b.fields)) return [];
  const out: ApiFieldIssue[] = [];
  for (const f of b.fields) {
    if (!f || typeof f !== "object") continue;
    const o = f as Record<string, unknown>;
    if (typeof o.path !== "string" || typeof o.code !== "string") continue;
    out.push({
      path: o.path,
      code: o.code,
      min: typeof o.min === "number" ? o.min : undefined,
      max: typeof o.max === "number" ? o.max : undefined,
      decimals: typeof o.decimals === "number" ? o.decimals : undefined,
    });
  }
  return out;
}

/**
 * One line to show for a failed request.
 *  - contract body (VALIDATION_ERROR / INVALID_JSON) → its localised `message`
 *  - a coded body (INVALID_BODY, INVALID_REQUEST, INVALID_PRICE, …) → the
 *    feature's own text via `codeToText` when it knows the code, else the
 *    server's localised `message` when the body carries `fields[]` (the
 *    validation pass added message + fields to those routes), else
 *    `fallback` (with `codeToText`) or the raw `error` (pre-contract
 *    behaviour, without it)
 *  - nothing usable → `fallback`
 */
export function apiErrorMessage(
  body: unknown,
  fallback: string,
  codeToText?: (code: string) => string | undefined,
): string {
  const b = asBody(body);
  const message = typeof b.message === "string" && b.message.trim() ? b.message : undefined;
  if (isValidationBody(b)) return message ?? fallback;
  const code = apiErrorCode(b);
  if (code) {
    const known = codeToText?.(code);
    if (known) return known;
    if (message && Array.isArray(b.fields)) return message;
    return codeToText ? fallback : code;
  }
  return fallback;
}

/** The server's localised validation message, when the body carries one
 *  (contract codes, or any code answered with `fields[]`). */
export function validationMessageOf(body: unknown): string | undefined {
  const b = asBody(body);
  const message = typeof b.message === "string" && b.message.trim() ? b.message : undefined;
  if (!message) return undefined;
  return isValidationBody(b) || Array.isArray(b.fields) ? message : undefined;
}

/**
 * Map server field errors onto form fields: `{ [formField]: localisedText }`.
 * `pathToField` renames server paths ("lines.0.quantity" → "qty-<uid>"); return
 * null to drop a path. Unmapped paths keep their server name. The first issue
 * per field wins.
 */
export function apiFieldErrors(
  body: unknown,
  dict: ValidationDict,
  locale: Locale,
  pathToField?: (path: string) => string | null,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of apiFieldIssues(body)) {
    const key = pathToField ? pathToField(issue.path) : issue.path;
    if (key === null || key in out) continue;
    out[key] = validationText(issue, dict, locale);
  }
  return out;
}

/** An Error carrying the parsed server body, for fetch wrappers that throw. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly body: unknown;
  readonly fields: ApiFieldIssue[];
  constructor(status: number, body: unknown, fallback?: string) {
    super(apiErrorMessage(body, fallback ?? `HTTP ${status}`));
    this.name = "ApiError";
    this.status = status;
    this.body = body;
    this.code = apiErrorCode(body);
    this.fields = apiFieldIssues(body);
  }
}

/** Build an ApiError from a non-OK Response (body may be non-JSON). */
export async function apiErrorFromResponse(res: Response, fallback?: string): Promise<ApiError> {
  const body = await res.json().catch(() => ({}));
  return new ApiError(res.status, body, fallback);
}
