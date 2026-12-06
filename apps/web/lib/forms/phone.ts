// Inline phone checks for web forms (lib/validators/egypt.ts is the rule).

import { isValidEgyptPhone, isValidEgyptPhoneAny } from "@/lib/validators/egypt";

/** Egyptian MOBILE (customers, staff). Empty is fine unless required. */
export function phoneIssue(raw: string, opts: { required?: boolean; landline?: boolean } = {}): "REQUIRED" | "INVALID_PHONE" | null {
  const v = raw.trim();
  if (!v) return opts.required ? "REQUIRED" : null;
  const ok = opts.landline ? isValidEgyptPhoneAny(v) : isValidEgyptPhone(v);
  return ok ? null : "INVALID_PHONE";
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function emailIssue(raw: string, opts: { required?: boolean } = {}): "REQUIRED" | "INVALID_EMAIL" | null {
  const v = raw.trim();
  if (!v) return opts.required ? "REQUIRED" : null;
  return EMAIL_RE.test(v) ? null : "INVALID_EMAIL";
}
