/**
 * Text / phone / email checks shared by mobile forms. Pure (the translator is
 * injected), so `node --test` covers them.
 *
 * Lengths are the SERVER's maxima (apps/web/app/api/**), so a person meets the
 * limit as a maxLength on the field instead of a raw 400.
 */
import { normalizeEgyptMobile } from "@matgary/domain/collections/normalize";

import { validationIssueText, type Translate } from "./number-field";

/** Trimmed-length check: null when fine, else the localised sentence. */
export function textError(
  value: string,
  rules: { required?: boolean; min?: number; max?: number },
  t: Translate,
): string | null {
  const s = value.trim();
  if (!s) return rules.required ? validationIssueText({ code: "REQUIRED" }, t) : null;
  if (rules.min !== undefined && s.length < rules.min) return validationIssueText({ code: "TOO_SHORT", min: rules.min }, t);
  if (rules.max !== undefined && s.length > rules.max) return validationIssueText({ code: "TOO_LONG", max: rules.max }, t);
  return null;
}

/**
 * An Egyptian mobile in E.164, or null. Same prefix rules as the server's
 * normalizeEgyptPhone (apps/web/lib/validators/egypt.ts) via the shared
 * domain mirror; Arabic-Indic and Persian digits accepted.
 */
export function egyptMobileE164(raw: string): string | null {
  return normalizeEgyptMobile(raw)?.e164 ?? null;
}

/**
 * Optional customer/staff mobile: empty is fine, anything typed must be an
 * Egyptian mobile — the server silently drops (sale) or nulls (staff) an
 * invalid one, so the client says so before submit.
 */
export function optionalMobileError(raw: string, t: Translate): string | null {
  if (!raw.trim()) return null;
  return egyptMobileE164(raw) ? null : validationIssueText({ code: "INVALID_PHONE" }, t);
}

// Deliberately loose (one "@", a dot in the domain, no spaces) — the server's
// zod .email() is the authority; this only catches obvious typos inline.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function optionalEmailError(raw: string, t: Translate): string | null {
  const s = raw.trim();
  if (!s) return null;
  return EMAIL_RE.test(s) ? null : validationIssueText({ code: "INVALID_EMAIL" }, t);
}
