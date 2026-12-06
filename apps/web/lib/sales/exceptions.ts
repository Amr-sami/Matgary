/**
 * Sale exceptions (audit SEC-06): the three things a sale can do that an
 * ordinary cashier sale cannot — a unit price other than the catalogue price,
 * a sale date outside the normal window, and selling past the shelf. Each one
 * needs an owner-granted permission (lib/permissions.ts OWNER_GRANTED_PERMISSIONS;
 * owners hold them implicitly through `can`) and every use is written to the
 * append-only `sale_exceptions` table INSIDE the sale's transaction, so a sale
 * that used an exception cannot commit without its audit row.
 *
 * What stays a normal cashier action (no permission): line discounts and the
 * order discount (percentage or fixed, as the POS has always offered), and
 * loyalty redemption. They are booked as discounts — discount_type /
 * discount_amount on the sales row — so they stay visible in every report,
 * unlike a silently lowered unit price. The product has no "maximum cashier
 * discount" rule today; none is invented here (see notes-pos.md).
 *
 * Pure policy + one insert helper. No route or session imports, so the repo
 * layer and tests can use it directly.
 */
import { sql } from "drizzle-orm";
import { DomainError } from "@/lib/errors";
import { can, type PermissionPrincipal } from "@/lib/permissions";
import type { withTenant } from "@/lib/db";

export type SaleExceptionKind = "price_override" | "backdate" | "oversell";

/** Which exceptions the actor may use. Built from the session by the route. */
export interface SaleAuthority {
  overridePrice: boolean;
  backdateSales: boolean;
  oversell: boolean;
}

/** The fail-closed default: a caller that passes no authority gets none. */
export const NO_SALE_AUTHORITY: SaleAuthority = Object.freeze({
  overridePrice: false,
  backdateSales: false,
  oversell: false,
});

export function saleAuthorityFor(principal: PermissionPrincipal | null | undefined): SaleAuthority {
  return {
    overridePrice: can(principal, "override_price"),
    backdateSales: can(principal, "backdate_sales"),
    oversell: can(principal, "oversell"),
  };
}

/**
 * How far back a sale date may sit without `backdate_sales`. 72 h covers the
 * offline outbox: a sale rung offline keeps its ring time (mobile always sends
 * `customDate` = the ring moment) and may legitimately sync up to three days
 * later; it also lets a cashier book yesterday's forgotten sale. Anything
 * older needs the permission. Measured against the server clock, so it does
 * not depend on the tenant's timezone.
 */
export const BACKDATE_WINDOW_MS = 72 * 60 * 60 * 1000;

/** Clock-skew allowance for a device clock slightly ahead of the server. A
 *  sale date beyond it is in the future and refused for everyone. */
export const FUTURE_SKEW_MS = 15 * 60 * 1000;

/** Money in piasters, for exact price comparison (numeric(12,2) column). */
export function toPiasters(v: number | string): number {
  return Math.round(Number(v) * 100);
}

export interface SaleExceptionRecord {
  kind: SaleExceptionKind;
  productId?: string | null;
  /** What the rule expected: list price, server "now", stock on hand. */
  originalValue: string;
  /** What the actor booked instead. */
  overriddenValue: string;
}

/**
 * Validate a client-chosen sale date. Returns the backdate exception to
 * record (only when the date is older than the window and the actor holds
 * `backdate_sales`), null for an ordinary date, and throws:
 *  - SALE_DATE_IN_FUTURE (400) beyond the skew allowance, for everyone;
 *  - BACKDATE_FORBIDDEN (403) older than the window without the permission.
 */
export function checkSaleDate(
  date: Date | undefined,
  now: Date,
  authority: SaleAuthority,
): SaleExceptionRecord | null {
  if (!date) return null;
  const t = date.getTime();
  if (!Number.isFinite(t)) throw new DomainError("INVALID_SALE_DATE", 400);
  if (t > now.getTime() + FUTURE_SKEW_MS) {
    throw new DomainError("SALE_DATE_IN_FUTURE", 400, {
      saleDate: date.toISOString(),
      serverNow: now.toISOString(),
    });
  }
  if (t >= now.getTime() - BACKDATE_WINDOW_MS) return null;
  if (!authority.backdateSales) {
    throw new DomainError("BACKDATE_FORBIDDEN", 403, {
      saleDate: date.toISOString(),
      earliestAllowed: new Date(now.getTime() - BACKDATE_WINDOW_MS).toISOString(),
      permission: "backdate_sales",
    });
  }
  return {
    kind: "backdate",
    originalValue: now.toISOString(),
    overriddenValue: date.toISOString(),
  };
}

/**
 * Compare a booked unit price with the catalogue price, to the piaster.
 * Returns the override to record, null when equal, or throws
 * PRICE_OVERRIDE_FORBIDDEN (403) when they differ and the actor lacks
 * `override_price`. Above or below list makes no difference.
 */
export function checkUnitPrice(
  product: { id: string; name: string; price: string | number },
  pricePerUnit: number,
  authority: SaleAuthority,
): SaleExceptionRecord | null {
  if (toPiasters(pricePerUnit) === toPiasters(product.price)) return null;
  if (!authority.overridePrice) {
    throw new DomainError("PRICE_OVERRIDE_FORBIDDEN", 403, {
      productId: product.id,
      productName: product.name,
      listPrice: Number(product.price),
      pricePerUnit,
      permission: "override_price",
    });
  }
  return {
    kind: "price_override",
    productId: product.id,
    originalValue: (toPiasters(product.price) / 100).toFixed(2),
    overriddenValue: (toPiasters(pricePerUnit) / 100).toFixed(2),
  };
}

type Tx = Parameters<Parameters<typeof withTenant>[1]>[0];

export interface SaleExceptionContext {
  tenantId: string;
  branchId: string | null;
  actorUserId: string | null;
  /** cart | legacy_sale | sale_edit */
  source: "cart" | "legacy_sale" | "sale_edit";
  invoiceId: string | null;
  saleId: string | null;
  reason?: string | null;
}

/** Append the exceptions this write used. No-op for an empty list. */
export async function recordSaleExceptions(
  tx: Tx,
  ctx: SaleExceptionContext,
  exceptions: readonly SaleExceptionRecord[],
): Promise<void> {
  if (exceptions.length === 0) return;
  const reason = ctx.reason?.trim() ? ctx.reason.trim().slice(0, 500) : null;
  for (const e of exceptions) {
    await tx.execute(sql`
      INSERT INTO sale_exceptions
        (tenant_id, branch_id, actor_user_id, kind, source, invoice_id, sale_id,
         product_id, original_value, overridden_value, reason)
      VALUES
        (${ctx.tenantId}, ${ctx.branchId}, ${ctx.actorUserId}, ${e.kind}, ${ctx.source},
         ${ctx.invoiceId}, ${ctx.saleId}, ${e.productId ?? null},
         ${e.originalValue}, ${e.overriddenValue}, ${reason})
    `);
  }
}
