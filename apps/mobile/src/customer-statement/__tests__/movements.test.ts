import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-ignore TS5097 — explicit .ts extension required by `node --test`
import { buildStatementMovements } from "../movements.ts";

const inv = (invoiceId: string, date: string, total: number, amountPaid: number) => ({
  invoiceId,
  date,
  total,
  amountPaid,
  balance: total - amountPaid,
  isPaid: amountPaid >= total,
});

test("آجل 500 with 200 paid at sale, then 100 later → down payment row + running balance", () => {
  const ledger = { invoices: [inv("INV-1", "2026-12-01T10:00:00Z", 500, 300)] } as never;
  const payments = [
    { invoiceId: "INV-1", amount: 100, method: "cash", recordedAt: "2026-12-03T15:30:00Z", voidedAt: null },
  ] as never;
  const m = buildStatementMovements(ledger, payments);
  assert.deepEqual(
    m.map((r) => [r.kind, r.method, r.debit, r.credit, r.balance]),
    [
      ["invoice", null, 500, 0, 500],
      ["payment", "at_sale", 0, 200, 300],
      ["payment", "cash", 0, 100, 200],
    ],
  );
});

test("cash sale: invoice and its at-sale payment net to zero; voided payments ignored", () => {
  const ledger = { invoices: [inv("INV-2", "2026-12-02T09:00:00Z", 150, 150)] } as never;
  const payments = [
    { invoiceId: "INV-2", amount: 50, method: "instapay", recordedAt: "2026-12-02T09:05:00Z", voidedAt: "2026-12-02T10:00:00Z" },
  ] as never;
  const m = buildStatementMovements(ledger, payments);
  assert.equal(m.length, 2);
  assert.equal(m[m.length - 1]!.balance, 0);
});
