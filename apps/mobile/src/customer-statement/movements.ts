/**
 * Customer statement movements — pure (no Expo imports) so node --test can
 * load it. Used by ./share.ts.
 */
import type { catalog } from "@matgary/api-client";

type Ledger = Pick<catalog.CustomerLedger, "invoices">;
type Payment = Pick<catalog.CustomerPaymentEvent, "invoiceId" | "amount" | "method" | "recordedAt" | "voidedAt">;

export interface StatementMovement {
  at: string;
  kind: "invoice" | "payment";
  invoiceId: string | null;
  /** Invoice total (debit) — 0 for payments. */
  debit: number;
  /** Payment amount (credit) — 0 for invoices. */
  credit: number;
  /** Payment method key, "at_sale" for money taken when the sale was made. */
  method: string | null;
  /** Running balance after this row (what the customer owes). */
  balance: number;
}

/**
 * Chronological account movements: each invoice (debit) and each payment
 * (credit) in time order with the running balance after it.
 *
 * Money taken AT THE MOMENT of a sale (a cash sale, or the down payment on
 * an آجل sale) is not a sale_payments row — it lives only in the invoice's
 * amountPaid. So for every invoice, amountPaid minus the recorded payments
 * against it becomes a synthetic "paid at sale" row at the invoice's time;
 * without it the statement lost the down payment and did not reconcile.
 */
export function buildStatementMovements(ledger: Ledger, payments: Payment[]): StatementMovement[] {
  const live = payments.filter((p) => !p.voidedAt);
  const recordedByInvoice = new Map<string, number>();
  for (const p of live) {
    if (!p.invoiceId) continue;
    recordedByInvoice.set(p.invoiceId, (recordedByInvoice.get(p.invoiceId) ?? 0) + p.amount);
  }
  type Row = Omit<StatementMovement, "balance"> & { order: number };
  const rows: Row[] = [];
  for (const inv of ledger.invoices) {
    rows.push({ at: inv.date, kind: "invoice", invoiceId: inv.invoiceId, debit: inv.total, credit: 0, method: null, order: 0 });
    const atSale = Math.round((inv.amountPaid - (recordedByInvoice.get(inv.invoiceId) ?? 0)) * 100) / 100;
    if (atSale > 0.004) {
      rows.push({ at: inv.date, kind: "payment", invoiceId: inv.invoiceId, debit: 0, credit: atSale, method: "at_sale", order: 1 });
    }
  }
  for (const p of live) {
    const at = typeof p.recordedAt === "string" ? p.recordedAt : new Date(p.recordedAt as unknown as string).toISOString();
    rows.push({ at, kind: "payment", invoiceId: p.invoiceId ?? null, debit: 0, credit: p.amount, method: p.method, order: 2 });
  }
  rows.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.order - b.order);
  let balance = 0;
  return rows.map(({ order: _order, ...r }) => {
    balance = Math.round((balance + r.debit - r.credit) * 100) / 100;
    return { ...r, balance };
  });
}

