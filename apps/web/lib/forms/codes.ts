// Digit codes (OTP, TOTP, last-4): Arabic-Indic / Persian digits folded,
// spaces and dashes dropped, every typed digit kept, capped at `max`.

import { normalizeDigitCode } from "@matgary/domain/validation/number-input";

export function digitCodeTyping(raw: string, max: number): string {
  return normalizeDigitCode(raw).slice(0, max);
}

/** Recovery codes ("ab12c-3d4e5"): fold digits, keep letters/dash, lowercase. */
export function recoveryCodeTyping(raw: string, max = 24): string {
  const folded = raw.replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x0660)).replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 0x06f0));
  return folded.replace(/[^0-9A-Za-z-]/g, "").toLowerCase().slice(0, max);
}
