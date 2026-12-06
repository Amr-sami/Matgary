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
 * Second review M-1: a discount by anyone but the owner is still allowed, but
 * it is no longer silent — every one is appended here as kind `discount`
 * (before / after amount and the effective percentage), on every sale path,
 * so the owner sees who gave what away. Loyalty redemption is not a cashier
 * choice (it spends the customer's own wallet) and is not recorded.
 *
 * Second review M-2: `price_change_near_sale` — a non-`override_price` user
 * changed a product's list price shortly after selling that product
 * themselves (the "drop the price, ring it, put it back" pattern). Written by
 * the price-change paths, see lib/sales/price-change-audit.ts.
 *
 * Pure policy + one insert helper. No route or session imports, so the repo
 * layer and tests can use it directly.
 */
import { sql } from "drizzle-orm";
import { DomainError } from "@/lib/errors";
import { can, isOwner, type PermissionPrincipal } from "@/lib/permissions";
import type { withTenant } from "@/lib/db";

export type SaleExceptionKind =
  | "price_override"
  | "backdate"
  | "oversell"
  | "discount"
  | "price_change_near_sale";

/** Which exceptions the actor may use. Built from the session by the route. */
export interface SaleAuthority {
  overridePrice: boolean;
  backdateSales: boolean;
  oversell: boolean;
  /** M-1: record every discount this actor gives. True for everyone but the
   *  owner (the owner's own discounts are the owner's business). */
  auditDiscounts: boolean;
}

/** The fail-closed default: a caller that passes no authority gets none,
 *  and its discounts are audited. */
export const NO_SALE_AUTHORITY: SaleAuthority = Object.freeze({
  overridePrice: false,
  backdateSales: false,
  oversell: false,
  auditDiscounts: true,
});

export function saleAuthorityFor(principal: PermissionPrincipal | null | undefined): SaleAuthority {
  return {
    overridePrice: can(principal, "override_price"),
    backdateSales: can(principal, "backdate_sales"),
    oversell: can(principal, "oversell"),
    auditDiscounts: !isOwner(principal),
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
  /** `discount`: the effective discount as a percentage of the amount it
   *  applies to (0–100, 2 dp). */
  percent?: number | null;
  /** Structured extras (discount type / value, scope, previous values). */
  detail?: Record<string, unknown> | null;
  /** Per-row link when it differs from the context's (a cart line). */
  saleId?: string | null;
  invoiceId?: string | null;
}

const money2 = (v: number | string): string => (toPiasters(v) / 100).toFixed(2);

/**
 * M-1: the audit row for a discount, or null when there is none to record
 * (no discount, or the actor is the owner). Never throws and never changes
 * the amount — the discount math stays where it is.
 *  - `base`: what the discount applies to (line subtotal / cart gross).
 *  - `amount`: the discount actually booked (already clamped to `base`).
 */
export function discountException(
  authority: SaleAuthority,
  input: {
    scope: "line" | "order";
    productId?: string | null;
    base: number;
    amount: number;
    discountType?: string | null;
    discountValue?: number | null;
    extra?: Record<string, unknown>;
  },
): SaleExceptionRecord | null {
  if (!authority.auditDiscounts) return null;
  if (!(input.amount > 0) || !(input.base > 0)) return null;
  const percent = Math.round((input.amount / input.base) * 10000) / 100;
  return {
    kind: "discount",
    productId: input.productId ?? null,
    originalValue: money2(input.base),
    overriddenValue: money2(input.base - input.amount),
    percent: Math.min(100, Math.max(0, percent)),
    detail: {
      scope: input.scope,
      discountType: input.discountType ?? null,
      discountValue: input.discountValue ?? null,
      discountAmount: Number(money2(input.amount)),
      ...(input.extra ?? {}),
    },
  };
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

export type SaleExceptionSource = "cart" | "legacy_sale" | "sale_edit" | "price_change";

type Tx = Parameters<Parameters<typeof withTenant>[1]>[0];

export interface SaleExceptionContext {
  tenantId: string;
  branchId: string | null;
  actorUserId: string | null;
  /** cart | legacy_sale | sale_edit | price_change (M-2) */
  source: SaleExceptionSource;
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
         product_id, original_value, overridden_value, reason, percent, detail)
      VALUES
        (${ctx.tenantId}, ${ctx.branchId}, ${ctx.actorUserId}, ${e.kind}, ${ctx.source},
         ${e.invoiceId ?? ctx.invoiceId}, ${e.saleId ?? ctx.saleId}, ${e.productId ?? null},
         ${e.originalValue}, ${e.overriddenValue}, ${reason},
         ${e.percent ?? null}, ${e.detail ? JSON.stringify(e.detail) : null}::jsonb)
    `);
  }
}
