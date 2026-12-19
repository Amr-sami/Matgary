import { sql, type SQL } from "drizzle-orm";

/**
 * A sales line's value AFTER returns (owner report 2026-12-19).
 *
 * `is_returned` is set by ANY return, even 1 of 3 pieces, so filtering
 * receivables on `is_returned = false` dropped the pieces the customer kept
 * (and what they still owed for them) from the statement, from settlement
 * and from "mark all paid". Receivables read the kept part instead:
 *
 *   returned = is_returned ? coalesce(returned_quantity, quantity_sold) : 0
 *   net      = total_price × (quantity_sold − returned) / quantity_sold
 *
 * Legacy rows (is_returned with no returned_quantity) were full returns.
 */
export function returnedQtyOf(row: {
  isReturned: boolean | null;
  returnedQuantity: number | null;
  quantitySold: number;
}): number {
  if (!row.isReturned) return 0;
  return Math.min(row.quantitySold, row.returnedQuantity ?? row.quantitySold);
}

export const round2 = (n: number) => Math.round(n * 100) / 100;

export function netLineTotal(row: {
  totalPrice: string | number;
  isReturned: boolean | null;
  returnedQuantity: number | null;
  quantitySold: number;
}): number {
  const qty = row.quantitySold;
  if (qty <= 0) return 0;
  const kept = qty - returnedQtyOf(row);
  return round2((Number(row.totalPrice) * kept) / qty);
}

/** SQL twin of returnedQtyOf, on the `sales` columns (optionally aliased). */
export function returnedQtySql(alias?: string): SQL {
  const c = (n: string) => sql.raw(alias ? `${alias}.${n}` : n);
  return sql`(CASE WHEN ${c("is_returned")} THEN LEAST(${c("quantity_sold")}, COALESCE(${c("returned_quantity")}, ${c("quantity_sold")})) ELSE 0 END)`;
}

/** SQL twin of netLineTotal. */
export function netTotalSql(alias?: string): SQL {
  const c = (n: string) => sql.raw(alias ? `${alias}.${n}` : n);
  return sql`ROUND(CAST(${c("total_price")} AS numeric(14,2)) * (${c("quantity_sold")} - ${returnedQtySql(alias)}) / NULLIF(${c("quantity_sold")}, 0), 2)`;
}

/** The line still has kept pieces (not fully returned). */
export function hasKeptSql(alias?: string): SQL {
  const c = (n: string) => sql.raw(alias ? `${alias}.${n}` : n);
  return sql`(${returnedQtySql(alias)} < ${c("quantity_sold")})`;
}
