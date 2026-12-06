// Digest settings field rules (input-validation pass). Mirrors
// PUT/PATCH /api/digest/settings: ownerPhone ≤ 40 (free text, rule 13),
// extra recipients name 1–100, phone free text (capped at 40 on the client),
// email a valid address or null.

import { emailIssue } from "@/lib/forms/phone";

export const DIGEST_LIMITS = { ownerPhone: 40, name: 100, phone: 40, email: 200 } as const;

export interface DigestExtraDraft {
  name: string;
  phone?: string | null;
  email?: string | null;
  locale?: "ar" | "en" | null;
}

export type DigestExtraIssues = Partial<Record<"name" | "phone" | "email", string>>;

/** Validation codes per field (common.validation.<code>). */
export function digestExtraIssues(ex: DigestExtraDraft): DigestExtraIssues {
  const out: DigestExtraIssues = {};
  const name = ex.name.trim();
  if (!name) out.name = "REQUIRED";
  else if (name.length > DIGEST_LIMITS.name) out.name = "TOO_LONG";
  if ((ex.phone ?? "").trim().length > DIGEST_LIMITS.phone) out.phone = "TOO_LONG";
  const e = emailIssue(ex.email ?? "");
  if (e) out.email = e;
  return out;
}

/** What is sent: trimmed, blanks as null (an empty email string is a 400). */
export function cleanDigestExtra(ex: DigestExtraDraft): DigestExtraDraft {
  const phone = (ex.phone ?? "").trim();
  const email = (ex.email ?? "").trim();
  return { ...ex, name: ex.name.trim(), phone: phone || null, email: email || null };
}
