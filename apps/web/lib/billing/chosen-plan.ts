import { isPeriodPlanKey, type PeriodPlanKey } from "@/lib/payments/plans";

/**
 * The plan a visitor picked on the public pricing section rides along as
 * `?plan=<key>` through /signup and /login, so that after creating the account
 * (or signing in) they land on /billing with that plan selected — not on the
 * dashboard, where the choice they already made would be lost.
 */
export function chosenPlanFromSearch(search: string | null | undefined): PeriodPlanKey | null {
  if (!search) return null;
  const raw = new URLSearchParams(search).get("plan");
  return raw && isPeriodPlanKey(raw) ? raw : null;
}

/** Where to send someone who has just signed up / in with a chosen plan. */
export function billingPathFor(plan: PeriodPlanKey): string {
  return `/billing?plan=${plan}`;
}

/** `?plan=<key>` to append to the signup ↔ login cross-links, or "". */
export function planQuery(plan: PeriodPlanKey | null): string {
  return plan ? `?plan=${plan}` : "";
}
