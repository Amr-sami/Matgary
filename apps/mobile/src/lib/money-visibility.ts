// Client mirror of the server's money-visibility rules (apps/web
// lib/finance/visibility.ts, SEC-09 / SEC-10). Presentation only: the server
// strips cost and nulls profit itself; this just hides the empty cells so the
// app never shows "0" or "NaN" where it has no access.

import { useSession } from "@/stores/session";

import { money } from "./format";

export interface MoneyVisibility {
  profit: boolean;
  cost: boolean;
}

export function useMoneyVisibility(): MoneyVisibility {
  const me = useSession((s) => s.me);
  const perms = new Set<string>(me?.permissions ?? []);
  const owner = !!me?.isOwner;
  return {
    profit: owner || perms.has("view_profit"),
    cost: owner || perms.has("view_cost"),
  };
}

/** money() for a figure the server may have redacted (null / absent) → "—". */
export function moneyOrDash(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value) ? money(value) : "—";
}
