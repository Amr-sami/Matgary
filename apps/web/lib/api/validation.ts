// The one validation-error contract for API routes (input-validation pass).
//
// 400 body:
//   {
//     "error": "VALIDATION_ERROR",
//     "message": "<localised sentence for the first problem>",
//     "fields": [ { "path": "lines.0.quantity", "code": "NOT_INTEGER", "min"?, "max"?, "decimals"? } ]
//   }
//
// Clients map `code` (+ min/max) to `common.validation.<code>` in the shared
// i18n dictionary and show it under the field named by `path`. `message` is
// for clients that only show one line. Raw zod text never leaves the server
// (it was English, and leaked schema internals).
//
// Invalid JSON → 400 { error: "INVALID_JSON", message }.

import { NextResponse } from "next/server";
import type { z } from "zod";
import { dictionaries, lookup, type Locale } from "@matgary/i18n";
import { LOCALE_COOKIE } from "@/lib/i18n/config";

export type ValidationCode =
  | "REQUIRED"
  | "INVALID_TYPE"
  | "NOT_A_NUMBER"
  | "NEGATIVE"
  | "NOT_INTEGER"
  | "TOO_MANY_DECIMALS"
  | "TOO_SMALL"
  | "TOO_LARGE"
  | "TOO_SHORT"
  | "TOO_LONG"
  | "INVALID_FORMAT"
  | "INVALID_EMAIL"
  | "INVALID_DATE"
  | "INVALID_VALUE"
  | "INVALID_PHONE"
  | "TOO_MANY_ITEMS"
  | "UNKNOWN_FIELD"
  | "INVALID";

export interface FieldError {
  path: string;
  code: ValidationCode | string;
  min?: number;
  max?: number;
  decimals?: number;
}

type Issue = z.core.$ZodIssue;

function num(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "bigint") return Number(v);
  return undefined;
}

export function issueToFieldError(issue: Issue): FieldError {
  const path = issue.path.map(String).join(".");
  const params = (issue as { params?: Record<string, unknown> }).params;
  if (params && typeof params.code === "string") {
    return clean({ path, code: params.code, min: num(params.min), max: num(params.max), decimals: num(params.decimals) });
  }
  switch (issue.code) {
    case "invalid_type": {
      const input = (issue as { input?: unknown }).input;
      return { path, code: input === undefined || input === null ? "REQUIRED" : "INVALID_TYPE" };
    }
    case "too_small": {
      const i = issue as { origin?: string; minimum: number | bigint };
      const min = num(i.minimum);
      if (i.origin === "string") return clean({ path, code: min === 1 ? "REQUIRED" : "TOO_SHORT", min });
      if (i.origin === "array" || i.origin === "set") return clean({ path, code: min === 1 ? "REQUIRED" : "TOO_SMALL", min });
      return clean({ path, code: "TOO_SMALL", min });
    }
    case "too_big": {
      const i = issue as { origin?: string; maximum: number | bigint };
      const max = num(i.maximum);
      if (i.origin === "string") return clean({ path, code: "TOO_LONG", max });
      if (i.origin === "array" || i.origin === "set") return clean({ path, code: "TOO_MANY_ITEMS", max });
      return clean({ path, code: "TOO_LARGE", max });
    }
    case "invalid_format": {
      const f = (issue as { format?: string }).format;
      if (f === "email") return { path, code: "INVALID_EMAIL" };
      if (f === "date" || f === "datetime" || f === "time") return { path, code: "INVALID_DATE" };
      return { path, code: "INVALID_FORMAT" };
    }
    case "not_multiple_of":
      return { path, code: "NOT_INTEGER" };
    case "invalid_union": {
      const input = (issue as { input?: unknown }).input;
      return { path, code: input === undefined || input === null ? "REQUIRED" : "INVALID_VALUE" };
    }
    case "invalid_value":
    case "invalid_key":
    case "invalid_element":
      return { path, code: "INVALID_VALUE" };
    case "unrecognized_keys":
      return { path, code: "UNKNOWN_FIELD" };
    default:
      return { path, code: "INVALID" };
  }
}

function clean(e: FieldError): FieldError {
  const out: FieldError = { path: e.path, code: e.code };
  if (e.min !== undefined) out.min = e.min;
  if (e.max !== undefined) out.max = e.max;
  if (e.decimals !== undefined) out.decimals = e.decimals;
  return out;
}

export function fieldErrors(error: z.ZodError): FieldError[] {
  return error.issues.map(issueToFieldError);
}

export function localeOf(req?: Request): Locale {
  const cookie = req?.headers.get("cookie") ?? "";
  const m = new RegExp(`(?:^|;\\s*)${LOCALE_COOKIE}=(ar|en)`).exec(cookie);
  if (m) return m[1] as Locale;
  const header = req?.headers.get("x-storo-locale") ?? req?.headers.get("accept-language") ?? "";
  return /^en\b/i.test(header) ? "en" : "ar";
}

/** Localised sentence for one field error (`common.validation.<code>`). */
export function validationMessage(e: Pick<FieldError, "code" | "min" | "max" | "decimals">, locale: Locale): string {
  const dict = dictionaries[locale];
  let msg = lookup(dict, `common.validation.${e.code}`);
  if (msg.startsWith("common.validation.")) msg = lookup(dict, "common.validation.INVALID");
  return msg
    .replace("{min}", e.min === undefined ? "" : String(e.min))
    .replace("{max}", e.max === undefined ? "" : String(e.max))
    .replace("{decimals}", e.decimals === undefined ? "" : String(e.decimals));
}

export function validationErrorResponse(error: z.ZodError, req?: Request): NextResponse {
  const fields = fieldErrors(error);
  const locale = localeOf(req);
  return NextResponse.json(
    { error: "VALIDATION_ERROR", message: fields[0] ? validationMessage(fields[0], locale) : "", fields },
    { status: 400 },
  );
}

export function invalidJsonResponse(req?: Request): NextResponse {
  return NextResponse.json(
    { error: "INVALID_JSON", message: validationMessage({ code: "INVALID_JSON" }, localeOf(req)) },
    { status: 400 },
  );
}

/**
 * Read + validate a JSON body in one step:
 *   const p = await parseJsonBody(req, schema);
 *   if (!p.ok) return p.response;
 */
export async function parseJsonBody<S extends z.ZodType>(
  req: Request,
  schema: S,
): Promise<{ ok: true; data: z.output<S> } | { ok: false; response: NextResponse }> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return { ok: false, response: invalidJsonResponse(req) };
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) return { ok: false, response: validationErrorResponse(parsed.error, req) };
  return { ok: true, data: parsed.data };
}
