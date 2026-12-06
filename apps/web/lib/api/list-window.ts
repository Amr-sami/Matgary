// Standard server-side time-window for time-series GET endpoints.
//
// Pattern (apply to every `/api/X` GET that returns time-ordered rows):
//
//   const since = resolveSinceWindow(req, { defaultDays: 60 });
//   const data = await listX(tenantId, branchId, since);
//
// Query-string contract:
//   ?all=1   → no cutoff (full history); use sparingly (exports, reports)
//   ?days=N  → cutoff at now() - N days (clamped to [1, 730])
//   (unset)  → uses the route's defaultDays
//
// Hot-path indexes (e.g. sales_tenant_branch_date_idx) make the resulting
// `... AND date >= $cutoff` a cheap range scan; without the cutoff the
// query plan degrades to a full-table sort on big tenants.

import type { NextRequest } from "next/server";

export function resolveSinceWindow(
  req: NextRequest,
  opts: { defaultDays: number },
): Date | undefined {
  const sp = req.nextUrl.searchParams;
  if (sp.get("all") === "1") return undefined;
  const daysRaw = sp.get("days");
  const days = daysRaw ? Math.min(730, Math.max(1, Number(daysRaw) || opts.defaultDays)) : opts.defaultDays;
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

/**
 * An explicit inclusive range `?from=<ISO>&to=<ISO>` (both required), for
 * pages that aggregate a user-picked period — the reports page sends its
 * local start-of-day / end-of-day instants so the server returns only that
 * period instead of the whole history (audit 2026-12, W2). Returns null when
 * absent or malformed; callers then fall back to resolveSinceWindow.
 */
export function resolveRange(req: NextRequest): { since: Date; until: Date } | null {
  const sp = req.nextUrl.searchParams;
  const from = sp.get("from");
  const to = sp.get("to");
  if (!from || !to) return null;
  const since = new Date(from);
  const until = new Date(to);
  if (Number.isNaN(since.getTime()) || Number.isNaN(until.getTime()) || since > until) return null;
  return { since, until };
}
