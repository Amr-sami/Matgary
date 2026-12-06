import { NextRequest, NextResponse } from "next/server";
import { guardCronRequest } from "@/lib/cron/auth";
import { withTenantDirectory } from "@/lib/db";
import { tenants } from "@/lib/db/schema";
import { materializeDueRecurringExpenses } from "@/lib/repo/operations";
import { logActivity } from "@/lib/repo/activity";

// Periodic sweep that spawns any due recurring-expense child rows for every
// tenant. Designed to be poked by an external scheduler (the docker-compose
// `cron` sidecar, a host-level crontab, or a managed cron service) on the
// hour. Hourly cadence is overkill for monthly recurrences but cheap and
// gives ~1 h worst-case latency for "my electricity bill didn't appear yet"
// without us building a queue.
//
// Security model:
//   - Refuses without a CRON_SECRET in env (no implicit "open mode").
//   - Constant-time bearer-token compare against the Authorization header.
//   - POST only — GET is browsable / cacheable / loggable, POST is not.
//   - Rate-limited per source IP (6/h) so a leaked secret can't be used to
//     hammer the materialiser into thousands of spawns.
//   - 401 returned without leaking *why* it was rejected (missing vs wrong).

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RATE_LIMIT = 6;
const RATE_WINDOW_SEC = 60 * 60;

export async function POST(req: NextRequest) {
  // Secret checked before the rate limit (lib/cron/auth.ts, audit SEC-03).
  const denied = await guardCronRequest(req, {
    bucket: "cron.recurring_expenses",
    limit: RATE_LIMIT,
    windowSec: RATE_WINDOW_SEC,
  });
  if (denied) return denied;

  // Fetch every tenant — there's no "active" flag today. If we add one later
  // (for cancelled/expired tenants we no longer want to bill or process),
  // filter here. Keeping the explicit `select` so a future column addition
  // doesn't accidentally widen the row.
  const rows = await withTenantDirectory((tx) => tx.select({ id: tenants.id, slug: tenants.slug }).from(tenants));

  const results: Array<{ tenantId: string; spawned: number }> = [];
  let totalSpawned = 0;
  let failures = 0;

  for (const t of rows) {
    try {
      const { spawned } = await materializeDueRecurringExpenses(t.id);
      results.push({ tenantId: t.id, spawned });
      totalSpawned += spawned;
      if (spawned > 0) {
        // Surface in the tenant's audit feed so an owner can see the system
        // (vs. a person) created the row.
        logActivity({
          tenantId: t.id,
          actorUserId: null,
          actorName: "نظام (جدولة)",
          action: "expense.recurring_materialized",
          category: "settings",
          metadata: { spawned },
        });
      }
    } catch (err) {
      failures += 1;
      // Don't abort the sweep on one tenant's failure.
      console.error(
        `[cron/recurring-expenses] tenant ${t.id} failed:`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  return NextResponse.json({
    ok: true,
    tenants: rows.length,
    totalSpawned,
    failures,
    // Per-tenant detail kept compact — useful for spot-checking but not
    // logged anywhere by default.
    results,
  });
}
