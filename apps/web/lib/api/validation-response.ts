// Variants of the shared validation-error contract (lib/api/validation.ts)
// for the routes that cannot use validationErrorResponse as-is:
//
//  - fieldErrorResponse: a check zod cannot express (the tenant segment of an
//    image URL, a username charset enforced in the repo, …) still answers with
//    the field-level body, so the client maps it like any other field error.
//  - validationBody: the same body as a plain object, for routes whose error
//    responses carry extra keys (`ok: false`, `requestId`).
//  - legacyCodeValidationResponse: routes that already answered a zod failure
//    with a documented UPPER_SNAKE code a client switches on (collections
//    INVALID_REQUEST, onboarding INVALID_INPUT, native INVALID_BODY) keep that
//    `error` value and gain `message` + `fields`. Additive, so old clients work.
//
// None of them ever echoes zod's own message text.

import { NextResponse } from "next/server";
import type { z } from "zod";
import { fieldErrors, localeOf, validationMessage, type FieldError } from "@/lib/api/validation";

export interface ValidationBody {
  error: "VALIDATION_ERROR";
  message: string;
  fields: FieldError[];
}

function bodyOf(fields: FieldError[], req?: Request): { message: string; fields: FieldError[] } {
  return { message: fields[0] ? validationMessage(fields[0], localeOf(req)) : "", fields };
}

/** The VALIDATION_ERROR body as an object (compose with route-specific keys). */
export function validationBody(error: z.ZodError, req?: Request): ValidationBody {
  return { error: "VALIDATION_ERROR", ...bodyOf(fieldErrors(error), req) };
}

/** The VALIDATION_ERROR body for checks done outside zod, as an object. */
export function fieldErrorBody(fields: FieldError[], req?: Request): ValidationBody {
  return { error: "VALIDATION_ERROR", ...bodyOf(fields, req) };
}

/** 400 VALIDATION_ERROR for checks done outside zod. */
export function fieldErrorResponse(fields: FieldError[], req?: Request): NextResponse {
  return NextResponse.json({ error: "VALIDATION_ERROR", ...bodyOf(fields, req) }, { status: 400 });
}

/** 400 with a route's existing validation code, plus `message` and `fields`. */
export function legacyCodeValidationResponse(
  code: string,
  error: z.ZodError,
  req?: Request,
  extra: Record<string, unknown> = {},
): NextResponse {
  return NextResponse.json({ error: code, ...extra, ...bodyOf(fieldErrors(error), req) }, { status: 400 });
}
