/**
 * Owner read of the append-only `sale_exceptions` trail (SEC-06 + second
 * review M-1 / M-2): discounts by staff, price overrides, backdated and
 * oversold sales, and list-price changes around a seller's own sale. The
 * table is written only by lib/sales/exceptions.ts / price-change-audit.ts;
 * this module only reads it (tenant-scoped by RLS and an explicit filter).
 * No cost is stored in the table, so nothing here needs view_cost.
 */
import { sql } from "drizzle-orm";
import { withTenant } from "@/lib/db";
import type { SaleExceptionKind } from "@/lib/sales/exceptions";

export const SALE_EXCEPTION_KINDS: readonly SaleExceptionKind[] = [
  "discount",
  "price_override",
  "backdate",
  "oversell",
  "price_change_near_sale",
];

export interface SaleExceptionRow {
  id: string;
  kind: SaleExceptionKind;
  source: string;
  invoiceId: string | null;
  saleId: string | null;
  productId: string | null;
  productName: string | null;
  actorUserId: string | null;
  actorName: string | null;
  originalValue: string;
  overriddenValue: string;
  percent: number | null;
  detail: Record<string, unknown> | null;
  reason: string | null;
  createdAt: string;
}

export async function listSaleExceptions(
  tenantId: string,
  opts: {
    from?: Date;
    to?: Date;
    kind?: SaleExceptionKind;
    actorUserId?: string;
    before?: Date;
    limit?: number;
  } = {},
): Promise<SaleExceptionRow[]> {
  const limit = Math.max(1, Math.min(opts.limit ?? 50, 200));
  return withTenant(tenantId, async (tx) => {
    const res = await tx.execute(sql`
      SELECT e.id, e.kind, e.source, e.invoice_id, e.sale_id, e.product_id,
             e.actor_user_id, e.original_value, e.overridden_value, e.percent,
             e.detail, e.reason, e.created_at,
             p.name AS product_name,
             m.display_name AS actor_name
      FROM sale_exceptions e
      LEFT JOIN products p ON p.tenant_id = e.tenant_id AND p.id = e.product_id
      LEFT JOIN tenant_members m ON m.tenant_id = e.tenant_id AND m.user_id = e.actor_user_id
      WHERE e.tenant_id = ${tenantId}
        ${opts.from ? sql`AND e.created_at >= ${opts.from.toISOString()}` : sql``}
        ${opts.to ? sql`AND e.created_at <= ${opts.to.toISOString()}` : sql``}
        ${opts.before ? sql`AND e.created_at < ${opts.before.toISOString()}` : sql``}
        ${opts.kind ? sql`AND e.kind = ${opts.kind}` : sql``}
        ${opts.actorUserId ? sql`AND e.actor_user_id = ${opts.actorUserId}` : sql``}
      ORDER BY e.created_at DESC, e.id DESC
      LIMIT ${limit}
    `);
    const rows = (Array.isArray(res) ? res : ((res as unknown as { rows?: unknown[] }).rows ?? [])) as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => ({
      id: String(r.id),
      kind: r.kind as SaleExceptionKind,
      source: String(r.source),
      invoiceId: (r.invoice_id as string | null) ?? null,
      saleId: (r.sale_id as string | null) ?? null,
      productId: (r.product_id as string | null) ?? null,
      productName: (r.product_name as string | null) ?? null,
      actorUserId: (r.actor_user_id as string | null) ?? null,
      actorName: (r.actor_name as string | null) ?? null,
      originalValue: String(r.original_value),
      overriddenValue: String(r.overridden_value),
      percent: r.percent == null ? null : Number(r.percent),
      detail: (r.detail as Record<string, unknown> | null) ?? null,
      reason: (r.reason as string | null) ?? null,
      createdAt: new Date(r.created_at as string).toISOString(),
    }));
  });
}
