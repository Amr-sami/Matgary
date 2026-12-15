import { t } from "@/i18n";

/**
 * A payroll warning in the user's language. The engine's `message` is English
 * (lib/payroll/engine.ts) and is shown only for a code with no translation
 * yet — field report 2026-12-15: the payroll list printed it raw in an
 * Arabic store.
 */
export function payrollWarningText(w: { code: string; message: string }): string {
  const key = `mobile.payroll.warningCodes.${w.code}`;
  const localized = t(key);
  return localized && localized !== key && !localized.startsWith("mobile.") ? localized : w.message;
}
