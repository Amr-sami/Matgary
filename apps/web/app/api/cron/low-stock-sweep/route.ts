// Daily low-stock sweep.
//
// External scheduler calls this hourly. For each non-suspended tenant we fire
// one `inventory.low_stock` per currently-below-threshold product, exactly
// once per calendar day in the tenant's timezone. Dedupe is link-based:
//
//   link = `/inventory/<productId>?lowStock=YYYY-MM-DD`
//
// A tenant that flipped a product in and out of the alert band in the same
// day gets one notification; the next day's sweep fires a fresh one if the
// product is still low. Owner-only (role gate inside fanoutEvent).

import { NextRequest, NextResponse } from "next/server";
import { and, eq, isNull, lte, sql } from "drizzle-orm";
import { db, withTenant, withTenantDirectory } from "@/lib/db";
import { products, tenants } from "@/lib/db/schema";
import { guardCronRequest } from "@/lib/cron/auth";
import { fanoutEvent } from "@/lib/notifications/dispatch";
import { listOwnerUserIds, wasAlreadyDispatched } from "@/lib/notifications/dedupe";
import { logger } from "@/lib/logger";
import { withCronLock } from "@/lib/cron/lock";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** `YYYY-MM-DD` in the tenant's local date. */
async function localDate(tz: string): Promise<string | null> {
  const rows = (await db.execute(sql`
    select (now() at time zone ${tz})::date::text as date
  `)) as unknown as { date: string }[] | { rows: { date: string }[] };
  const row = Array.isArray(rows) ? rows[0] : rows?.rows?.[0];
  return row?.date ?? null;
}

export async function POST(req: NextRequest) {
  const blocked = await guardCronRequest(req, { bucket: "cron.low_stock_sweep" });
  if (blocked) return blocked;
  // One run at a time (audit 2026-12, P2): the jobs below send messages or
  // write data with check-then-act dedupe, so an overlapping run could repeat
  // them. Lease renewed every 60 s while alive; expires 10 min after a crash.
  const outcome = await withCronLock("low-stock-sweep", 10 * 60_000, async () => {

    const tenantRows = await withTenantDirectory((tx) =>
    tx
      .select({ id: tenants.id, tz: tenants.timezone })
      .from(tenants)
      .where(sql`${tenants.suspendedAt} IS NULL`),
  );

    let fanned = 0;
    let deduped = 0;
    let failed = 0;

    for (const t of tenantRows) {
      try {
        const date = await localDate(t.tz);
        if (!date) continue;
        // The link already carries the local date, so it alone makes the
        // bucket "one per product per local day". `since` only bounds the
        // scan. It used to be `${date}T00:00Z`, which for any zone east of
        // UTC starts AFTER local midnight: Cairo's first run of the day
        // (22:00Z) fell before it, so 23:00Z and 00:00Z re-sent the same alert
        // every hour. 48 h covers every offset (UTC−12…+14).
        const since = new Date(Date.now() - 48 * 60 * 60 * 1000);

        const owners = await listOwnerUserIds(t.id);
        if (owners.length === 0) continue;

        // `products` is RLS-scoped — this read must run inside withTenant.
        const low = await withTenant(t.id, (tx) =>
          tx
            .select({
              id: products.id,
              name: products.name,
              quantity: products.quantity,
              threshold: products.lowStockThreshold,
            })
            .from(products)
            .where(
              and(
                eq(products.tenantId, t.id),
                isNull(products.archivedAt),
                lte(products.quantity, products.lowStockThreshold),
              ),
            ),
        );
        if (low.length === 0) continue;

        for (const p of low) {
          const link = `/inventory/${p.id}?lowStock=${date}`;
          // One recipient is enough to decide — all owners share the dedupe
          // bucket (one notification row per owner, one dispatch per product
          // per day).
          const already = await wasAlreadyDispatched({
            tenantId: t.id,
            userId: owners[0]!,
            kind: "low_stock",
            link,
            since,
          });
          if (already) {
            deduped += 1;
            continue;
          }
          await fanoutEvent(t.id, null, "inventory.low_stock", {
            productName: p.name,
            remainingQty: p.quantity,
            threshold: p.threshold,
            link,
          });
          fanned += 1;
        }
      } catch (err) {
        failed += 1;
        logger.error({
          event: "cron.low_stock_sweep.tenant_failed",
          tenantId: t.id,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return NextResponse.json({ tenants: tenantRows.length, fanned, deduped, failed });
  });
  if (!outcome.ran) return NextResponse.json({ skipped: "already_running" });
  return outcome.value;
}
