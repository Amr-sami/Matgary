/**
 * Second security review M-2: `override_price` could be side-stepped by
 * editing the LIST price around a sale — drop it to 0.01, ring the sale (it
 * now matches list, so no price_override exception), put it back. The
 * permission that allows the list-price edit (`manage_inventory`) stays where
 * the owner put it (see notes); this module adds the evidence instead:
 *
 *  1. every list-price change on every path lands in the append-only
 *     `product_price_changes` trail (who, old, new, which path) inside the
 *     same transaction as the change;
 *  2. a sale by someone without `override_price` of a product whose price
 *     THEY lowered within PRICE_CHANGE_SALE_WINDOW_MS is recorded as a
 *     `price_change_near_sale` sale exception (sale-time side);
 *  3. a price RAISE by someone without `override_price` of a product THEY
 *     sold at the old (lower) price within the window is recorded the same
 *     way, against that sale (restore side — also catches a sale whose date
 *     was moved back inside the 72 h window).
 *
 * Nothing is refused and no amount changes: this is audit evidence for the
 * owner, written into the same owner-visible `sale_exceptions` list.
 */
import { sql } from "drizzle-orm";
import { can, type Permission } from "@/lib/permissions";
import type { withTenant } from "@/lib/db";
import {
  BACKDATE_WINDOW_MS,
  recordSaleExceptions,
  toPiasters,
  type SaleExceptionRecord,
} from "@/lib/sales/exceptions";

type Tx = Parameters<Parameters<typeof withTenant>[1]>[0];

/** How close a list-price change and the same user's sale must be to be
 *  flagged. A heuristic for the owner's review list, not a rule that refuses
 *  anything; the owner may want it tunable (see notes). */
export const PRICE_CHANGE_SALE_WINDOW_MS = 2 * 60 * 60 * 1000;

/** Where a list-price change came from (free text in the trail). */
export type PriceChangeSource =
  | "product_patch"
  | "product_bulk"
  | "ai_price"
  | "ai_bulk_price"
  | "ai_product_update"
  | "ai_rollback"
  | "ai_import"
  | "csv_import";

export interface PriceChangeAudit {
  actorUserId: string | null;
  source: PriceChangeSource;
}

const money2 = (v: number | string): string => (toPiasters(v) / 100).toFixed(2);

/** Whether the actor holds `override_price`, read from the membership row
 *  inside the caller's tenant transaction (the AI / import executors have a
 *  user id, not a session). Unknown actor = no authority. */
async function actorHolds(tx: Tx, tenantId: string, userId: string | null, perm: Permission) {
  if (!userId) return false;
  const res = await tx.execute(sql`
    SELECT role, permissions FROM tenant_members
    WHERE tenant_id = ${tenantId} AND user_id = ${userId}
    LIMIT 1
  `);
  const row = rowsOf<{ role: string | null; permissions: string[] | null }>(res)[0];
  if (!row) return false;
  return can({ role: row.role, permissions: (row.permissions ?? []) as Permission[] }, perm);
}

function rowsOf<T>(res: unknown): T[] {
  const r = res as { rows?: T[] };
  if (Array.isArray(r?.rows)) return r.rows;
  return Array.isArray(res) ? (res as T[]) : [];
}

/**
 * Record one list-price change (no-op when the price did not move, to the
 * piaster) and, for an actor without `override_price` who RAISED the price,
 * flag their own recent sales of the product at the old price.
 */
export async function recordPriceChange(
  tx: Tx,
  input: {
    tenantId: string;
    productId: string;
    oldPrice: number | string;
    newPrice: number | string;
    audit: PriceChangeAudit;
    now?: Date;
  },
): Promise<void> {
  const { tenantId, productId, audit } = input;
  if (toPiasters(input.oldPrice) === toPiasters(input.newPrice)) return;
  const oldPrice = money2(input.oldPrice);
  const newPrice = money2(input.newPrice);
  await tx.execute(sql`
    INSERT INTO product_price_changes
      (tenant_id, product_id, actor_user_id, source, old_price, new_price)
    VALUES (${tenantId}, ${productId}, ${audit.actorUserId}, ${audit.source}, ${oldPrice}, ${newPrice})
  `);
  if (toPiasters(newPrice) <= toPiasters(oldPrice)) return;
  if (!audit.actorUserId) return;
  if (await actorHolds(tx, tenantId, audit.actorUserId, "override_price")) return;

  // The sale date is client-chosen inside the 72 h backdate window, so look
  // back over that whole window (a sale moved back within it must not dodge
  // the check); the unit-price match keeps the list to the sales that used
  // the lowered price.
  const now = input.now ?? new Date();
  const since = new Date(now.getTime() - Math.max(PRICE_CHANGE_SALE_WINDOW_MS, BACKDATE_WINDOW_MS));
  const sales = rowsOf<{
    id: string;
    invoice_id: string | null;
    branch_id: string | null;
    quantity_sold: number;
    price_per_unit: string;
    sale_date: Date | string;
  }>(
    await tx.execute(sql`
      SELECT id, invoice_id, branch_id, quantity_sold, price_per_unit, sale_date
      FROM sales
      WHERE tenant_id = ${tenantId}
        AND product_id = ${productId}
        AND recorded_by_user_id = ${audit.actorUserId}
        AND sale_date >= ${since.toISOString()}
        AND price_per_unit = ${oldPrice}::numeric
      ORDER BY sale_date DESC
      LIMIT 20
    `),
  );
  for (const s of sales) {
    await recordSaleExceptions(
      tx,
      {
        tenantId,
        branchId: s.branch_id,
        actorUserId: audit.actorUserId,
        source: "price_change",
        invoiceId: s.invoice_id,
        saleId: s.id,
      },
      [
        {
          kind: "price_change_near_sale",
          productId,
          originalValue: newPrice,
          overriddenValue: money2(s.price_per_unit),
          detail: {
            side: "raised_after_sale",
            listPriceBefore: Number(oldPrice),
            listPriceAfter: Number(newPrice),
            quantity: Number(s.quantity_sold),
            saleDate: new Date(s.sale_date).toISOString(),
            changeSource: audit.source,
          },
        },
      ],
    );
  }
}

/**
 * Sale-time side: for a seller without `override_price`, the products in
 * this sale whose list price the seller lowered within the window, as
 * `price_change_near_sale` records. `products` carries each product's
 * `updatedAt` so the trail is only queried when one of them changed
 * recently (every stock movement bumps updatedAt, so this is a pre-filter,
 * not the test).
 */
export async function priceChangesBeforeSale(
  tx: Tx,
  input: {
    tenantId: string;
    actorUserId: string | null;
    overridePrice: boolean;
    lines: Array<{ productId: string; pricePerUnit: number; updatedAt: Date | null; saleId?: string | null }>;
    now?: Date;
  },
): Promise<SaleExceptionRecord[]> {
  if (input.overridePrice || !input.actorUserId || input.lines.length === 0) return [];
  const now = input.now ?? new Date();
  const since = new Date(now.getTime() - PRICE_CHANGE_SALE_WINDOW_MS);
  const recent = input.lines.filter((l) => l.updatedAt && l.updatedAt.getTime() >= since.getTime());
  if (recent.length === 0) return [];
  const ids = Array.from(new Set(recent.map((l) => l.productId)));
  const changes = rowsOf<{
    product_id: string;
    old_price: string;
    new_price: string;
    source: string;
    created_at: Date | string;
  }>(
    await tx.execute(sql`
      SELECT DISTINCT ON (product_id) product_id, old_price, new_price, source, created_at
      FROM product_price_changes
      WHERE tenant_id = ${input.tenantId}
        AND product_id IN (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
        AND actor_user_id = ${input.actorUserId}
        AND created_at >= ${since.toISOString()}
      ORDER BY product_id, created_at DESC
    `),
  );
  const out: SaleExceptionRecord[] = [];
  for (const c of changes) {
    // Only a LOWERED price matters (selling above the old list is not an
    // under-ring).
    if (toPiasters(c.new_price) >= toPiasters(c.old_price)) continue;
    for (const l of recent.filter((x) => x.productId === c.product_id)) {
      out.push({
        kind: "price_change_near_sale",
        productId: c.product_id,
        saleId: l.saleId ?? null,
        originalValue: money2(c.old_price),
        overriddenValue: money2(l.pricePerUnit),
        detail: {
          side: "lowered_before_sale",
          listPriceBefore: Number(money2(c.old_price)),
          listPriceAfter: Number(money2(c.new_price)),
          priceChangedAt: new Date(c.created_at).toISOString(),
          changeSource: c.source,
        },
      });
    }
  }
  return out;
}
