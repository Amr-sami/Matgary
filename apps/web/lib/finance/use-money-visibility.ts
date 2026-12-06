"use client";

// Client mirror of lib/finance/visibility.ts, for HIDING cost / profit UI
// that the server no longer sends (SEC-09 / SEC-10). Presentation only: the
// server strips the fields itself, this just avoids "0" / "undefined" cells.

import { useSession } from "next-auth/react";

import type { Permission } from "@/lib/permissions";

import { moneyVisibility, type MoneyVisibility } from "./visibility";

export function useMoneyVisibility(): MoneyVisibility {
  const { data: session } = useSession();
  const user = session?.user as { role?: string | null; permissions?: Permission[] } | undefined;
  return moneyVisibility(
    user ? { role: user.role ?? null, permissions: user.permissions ?? [] } : null,
  );
}
