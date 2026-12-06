"use client";

import { useState } from "react";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { addExpense } from "@/lib/api/expenses";
import type { SupplierDescriptor } from "@/lib/types";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { formatCurrency } from "@/lib/i18n/format";
import { NumberInput } from "../ui/NumberInput";
import { numberToField, parseNumberField, type NumberFieldSpec } from "@/lib/forms/number-field";
import { useSubmitLock } from "@/lib/forms/submit-lock";

/** A supplier payment must be > 0 (client rule, stricter than POST
 *  /api/expenses `amount min(0)` — kept, decision 5). ≤ 2 dp, ≤ storage cap. */
const PAYMENT_SPEC: NumberFieldSpec = { kind: "money", min: 0.01 };
/** POST /api/expenses: title 1–200, note ≤ 500. */
const TITLE_MAX = 200;
const NOTE_MAX = 500;

interface SupplierPaymentModalProps {
  isOpen: boolean;
  onClose: () => void;
  supplier: SupplierDescriptor;
  onSaved: () => void | Promise<void>;
  onError: (message: string) => void;
}

/**
 * Settle a supplier from their own detail page. A supplier payment IS an
 * expense (`category: "supplier"` + `supplierId`) — the same POST /api/expenses
 * the Expenses page's form sends, which debits the supplier balance server-side.
 * This modal pins the category and the supplier so the user only types an
 * amount, instead of being sent to /expenses to re-pick the supplier.
 */
export function SupplierPaymentModal({
  isOpen,
  onClose,
  supplier,
  onSaved,
  onError,
}: SupplierPaymentModalProps) {
  const t = useDictionary().app.suppliers.detail.paymentModal;
  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t.title}>
      {/* Modal renders nothing while closed, so the form mounts fresh on
          every open — a second payment never inherits the first one's fields. */}
      <PaymentForm
        supplier={supplier}
        onClose={onClose}
        onSaved={onSaved}
        onError={onError}
      />
    </Modal>
  );
}

function PaymentForm({
  supplier,
  onClose,
  onSaved,
  onError,
}: Omit<SupplierPaymentModalProps, "isOpen">) {
  const dict = useDictionary();
  const locale = useLocale();
  const t = dict.app.suppliers.detail.paymentModal;
  const form = dict.app.expenses.form;
  const [title, setTitle] = useState(() =>
    t.defaultTitle.replace("{name}", supplier.name),
  );
  const [amount, setAmount] = useState<string>(() =>
    supplier.balance > 0 ? numberToField(Math.round(supplier.balance * 100) / 100) : "",
  );
  const [note, setNote] = useState("");
  const { pending: loading, run } = useSubmitLock();
  const [tried, setTried] = useState(false);
  const parsed = parseNumberField(amount, PAYMENT_SPEC);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!title.trim() || !parsed.ok) return;
    const value = parsed.value as number;
    void run(async () => {
      try {
        await addExpense({
          title: title.trim(),
          amount: value,
          category: "supplier",
          supplierId: supplier.id,
          note: note.trim() || undefined,
        });
        await onSaved();
        onClose();
      } catch (err) {
        onError(err instanceof Error ? err.message : dict.app.common.error);
      }
    });
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="p-4 bg-gray-50 rounded-lg">
        <p className="font-medium" dir="auto">
          {supplier.name}
        </p>
        <p className="text-sm text-text-secondary">
          {t.owed.replace("{amount}", formatCurrency(supplier.balance, locale))}
        </p>
      </div>

      <NumberInput
        id="supplier-payment-amount"
        label={form.amountLabel}
        spec={PAYMENT_SPEC}
        placeholder={form.amountPlaceholder}
        value={amount}
        onValueChange={setAmount}
        showError={tried}
        required
        autoFocus
      />

      <Input
        label={form.titleLabel}
        value={title}
        maxLength={TITLE_MAX}
        onChange={(e) => setTitle(e.target.value)}
        required
      />

      <Input
        label={form.noteLabel}
        placeholder={form.notePlaceholder}
        value={note}
        maxLength={NOTE_MAX}
        onChange={(e) => setNote(e.target.value)}
      />

      <p className="text-xs text-text-secondary">{t.hint}</p>

      <div className="flex gap-3 pt-2">
        <Button
          type="button"
          variant="ghost"
          onClick={onClose}
          className="flex-1"
        >
          {dict.app.common.cancel}
        </Button>
        <Button
          type="submit"
          loading={loading}
          disabled={!title.trim() || !parsed.ok}
          className="flex-1"
        >
          {t.submit}
        </Button>
      </div>
    </form>
  );
}
