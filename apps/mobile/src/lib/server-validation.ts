/**
 * The server's 400 contract, turned into what a mobile form shows.
 *
 *   400 { error: "VALIDATION_ERROR", message, fields: [{ path, code, min?, max?, decimals? }] }
 *   400 { error: "INVALID_JSON", message }
 *   older routes: { error: "<text or CODE>" }
 *
 * Field messages are rebuilt on the phone from `code` (+ min/max/decimals) in
 * the app's own locale — `common.validation.<CODE>` — so the copy matches the
 * inline client-side errors word for word. Pure: `t` is injected.
 */
import type { ValidationFieldIssue } from "@matgary/api-client";

import { validationIssueText, type Translate } from "./number-field";

/** Structural subset of ApiError (no runtime import → node-testable). */
export interface ValidationErrorLike {
  code: string | null;
  status: number | null;
  message: string;
  fields?: readonly ValidationFieldIssue[];
}

const CONTRACT = new Set(["VALIDATION_ERROR", "INVALID_JSON"]);

/**
 * The one line for a contract 400, or null when `error` is not one (callers
 * then fall back to their existing copy).
 */
export function validationErrorText(error: ValidationErrorLike, t: Translate): string | null {
  const first = error.fields?.[0];
  // A route that keeps its own code (collections' INVALID_REQUEST) but adds
  // `fields` is rendered the same way.
  if (first && error.code !== "INVALID_JSON") return validationIssueText(first, t);
  if (!error.code || !CONTRACT.has(error.code)) return null;
  if (error.code === "INVALID_JSON") return t("common.validation.INVALID_JSON");
  return error.message && error.message !== error.code ? error.message : t("common.validation.INVALID");
}

/**
 * Field messages keyed by the form's own field names. `map` sends a server
 * path (or path prefix: "lines" covers "lines.0.quantity") to a field key;
 * unmapped issues are returned in `rest` so the screen can show them in its
 * banner instead of dropping them.
 */
export function fieldErrorsFromServer<K extends string>(
  error: ValidationErrorLike,
  map: Record<string, K>,
  t: Translate,
): { byField: Partial<Record<K, string>>; rest: string[] } {
  const byField: Partial<Record<K, string>> = {};
  const rest: string[] = [];
  for (const issue of error.fields ?? []) {
    let key: K | undefined;
    for (const [path, field] of Object.entries(map) as [string, K][]) {
      if (issue.path === path || issue.path.startsWith(`${path}.`)) {
        key = field;
        break;
      }
    }
    const text = validationIssueText(issue, t);
    if (key !== undefined) {
      if (byField[key] === undefined) byField[key] = text;
    } else rest.push(text);
  }
  return { byField, rest };
}
