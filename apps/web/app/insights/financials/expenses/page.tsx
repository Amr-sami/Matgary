// /insights/financials/expenses — real CRUD (Slice 2b.1).
//
// Server is the single source of truth. All mutations go through the
// /api/financials/expenses{,[id],[id]/void} routes which enforce
// permissions (manage_expenses) + tenant isolation + audit.

"use client";

import { useMemo, useState } from "react";
import { Plus, X } from "@/lib/icons";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { Modal } from "@/components/ui/Modal";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { formatCurrency } from "@/lib/i18n/format";
import {
  useDictionary,
  useLocale,
} from "@/components/i18n/DictionaryProvider";
import { NumberInput } from "@/components/ui/NumberInput";
import { parseNumberField, numberToField, type NumberFieldSpec } from "@/lib/forms/number-field";
import { apiErrorMessage, apiFieldErrors } from "@/lib/forms/api-error";
import { isDateOnly, localToday } from "@/lib/forms/dates";
import { validationText } from "@/lib/forms/messages";
import { useSubmitLock } from "@/lib/forms/submit-lock";
import {
  useFinanceCategories,
  useFinanceExpenses,
  type FinanceCategoryNode,
  type FinanceExpenseListItem,
} from "@/hooks/useFinancials";

const PAYMENT_METHODS = ["cash", "instapay", "wallet", "card", "other"] as const;
type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/** POST/PATCH /api/financials/expenses: amount ≥ 0 (0 stays valid — server
 *  rule, undefined rule 6), title 1–200, referenceNumber ≤ 80, note ≤ 500. */
const FIN_EXPENSE_AMOUNT_SPEC: NumberFieldSpec = { kind: "money" };
const FIN_EXPENSE_LIMITS = { title: 200, reference: 80, note: 500 } as const;

export default function FinancialsExpensesPage() {
  const dict = useDictionary();
  const locale = useLocale();
  const t = dict.app.financials;
  const fx = dict.app.financials;
  const c = fx.crud;
  const isRtl = locale === "ar";

  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"posted" | "voided" | "any">("posted");
  const [categoryId, setCategoryId] = useState<string>("");
  const [paymentMethod, setPaymentMethod] = useState<string>("");

  const { data, loading, error, forbidden, refresh } = useFinanceExpenses({
    status,
    categoryId: categoryId || undefined,
    paymentMethod: paymentMethod || undefined,
    search: search.trim() || undefined,
  });
  const { tree, loading: catLoading } = useFinanceCategories();

  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<FinanceExpenseListItem | null>(null);
  const [voidTarget, setVoidTarget] = useState<FinanceExpenseListItem | null>(null);
  // ConfirmDialog in Slice 2b.1 doesn't support a free-text input slot, so
  // void reason is not captured from the UI yet. The API still accepts
  // `reason`; a dedicated reason prompt lands in Slice 2b.2 with the
  // money-movement reversal UX.

  async function handleVoid() {
    if (!voidTarget) return;
    try {
      const res = await fetch(
        `/api/financials/expenses/${voidTarget.id}/void`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        },
      );
      if (!res.ok) throw new Error(`Void failed (${res.status})`);
      setVoidTarget(null);
      await refresh();
    } catch (err) {
      console.error("[finance] void expense failed:", err);
    }
  }

  // Flat category list for the filter dropdown (groups + leaves).
  const categoryOptions = useMemo(
    () => (tree ? flattenCategories(tree, isRtl) : []),
    [tree, isRtl],
  );

  return (
    <div className="space-y-4">
      {/* Toolbar: filters + create */}
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex-1 min-w-[200px]">
          <Input
            label={c.search}
            placeholder={
              c.searchPlaceholder
            }
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="w-[180px]">
          <Select
            label={c.status}
            value={status}
            onChange={(e) => setStatus(e.target.value as "posted" | "voided" | "any")}
            options={[
              { value: "posted", label: c.statusPosted },
              { value: "voided", label: c.statusVoided },
              { value: "any", label: c.statusAll },
            ]}
          />
        </div>
        <div className="w-[220px]">
          <Select
            label={c.category}
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
            placeholder={c.allCategories}
            options={categoryOptions}
          />
        </div>
        <div className="w-[160px]">
          <Select
            label={c.paymentMethod}
            value={paymentMethod}
            onChange={(e) => setPaymentMethod(e.target.value)}
            placeholder={c.anyMethod}
            options={PAYMENT_METHODS.map((m) => ({
              value: m,
              label: paymentLabel(m, c.paymentMethods),
            }))}
          />
        </div>
        <Button onClick={() => setCreateOpen(true)} className="whitespace-nowrap">
          <Plus className="w-4 h-4 me-1" />
          {fx.expensesPage.newExpense}
        </Button>
      </div>

      {/* List */}
      {forbidden ? (
        <ForbiddenPanel />
      ) : loading && !data ? (
        <PageSkeleton rows={8} />
      ) : error && !data ? (
        <ErrorPanel message={error} onRetry={refresh} />
      ) : !data || data.data.length === 0 ? (
        <EmptyState type="sales" message={t.empty.hint} />
      ) : (
        <div className="bg-white rounded-xl border border-border overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-bg-main text-text-secondary text-xs uppercase">
                <tr>
                  <th className="text-start px-4 py-3">
                    {c.date}
                  </th>
                  <th className="text-start px-4 py-3">
                    {c.title}
                  </th>
                  <th className="text-start px-4 py-3">
                    {c.category}
                  </th>
                  <th className="text-start px-4 py-3">
                    {c.paymentShort}
                  </th>
                  <th className="text-end px-4 py-3">
                    {c.amount}
                  </th>
                  <th className="text-end px-4 py-3" />
                </tr>
              </thead>
              <tbody>
                {data.data.map((row) => (
                  <tr
                    key={row.id}
                    className={
                      "border-t border-border " +
                      (row.status === "voided" ? "opacity-50" : "")
                    }
                  >
                    <td className="px-4 py-3 whitespace-nowrap tabular-nums">
                      {new Date(row.date).toLocaleDateString(
                        locale === "ar" ? "ar-EG" : "en-GB",
                        { year: "numeric", month: "short", day: "2-digit" },
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-text-primary">
                        {row.title}
                      </div>
                      {row.referenceNumber && (
                        <div className="text-xs text-text-secondary">
                          #{row.referenceNumber}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {isRtl
                        ? row.categoryNameAr ?? "—"
                        : row.categoryNameEn ?? "—"}
                    </td>
                    <td className="px-4 py-3">
                      {row.paymentMethod
                        ? paymentLabel(row.paymentMethod, c.paymentMethods)
                        : "—"}
                    </td>
                    <td className="px-4 py-3 text-end tabular-nums font-medium">
                      {formatCurrency(row.amount, locale)}
                    </td>
                    <td className="px-4 py-3 text-end whitespace-nowrap">
                      {row.status === "voided" ? (
                        <Badge variant="other">
                          {c.statusVoided}
                        </Badge>
                      ) : (
                        <div className="inline-flex gap-1">
                          <button
                            type="button"
                            onClick={() => setEditing(row)}
                            className="text-xs px-2 py-1 rounded border border-border hover:border-accent"
                          >
                            {c.edit}
                          </button>
                          <button
                            type="button"
                            onClick={() => setVoidTarget(row)}
                            className="text-xs px-2 py-1 rounded border border-border hover:border-danger hover:text-danger"
                          >
                            {c.void}
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Create modal */}
      {createOpen && (
        <ExpenseFormModal
          mode="create"
          categories={tree ?? []}
          catsLoading={catLoading}
          onClose={() => setCreateOpen(false)}
          onSaved={async () => {
            setCreateOpen(false);
            await refresh();
          }}
        />
      )}

      {/* Edit modal */}
      {editing && (
        <ExpenseFormModal
          mode="edit"
          categories={tree ?? []}
          catsLoading={catLoading}
          initial={editing}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await refresh();
          }}
        />
      )}

      {/* Void confirm */}
      {voidTarget && (
        <ConfirmDialog
          isOpen={true}
          onClose={() => setVoidTarget(null)}
          onConfirm={handleVoid}
          title={fx.expensesPage.voidTitle}
          message={fx.expensesPage.voidMessage.replace("{title}", voidTarget.title)}
          confirmText={fx.expensesPage.voidConfirm}
          variant="danger"
        />
      )}
    </div>
  );
}

// ─── Expense form (create + edit) ──────────────────────────────────────────

function ExpenseFormModal({
  mode,
  categories,
  catsLoading,
  initial,
  onClose,
  onSaved,
}: {
  mode: "create" | "edit";
  categories: FinanceCategoryNode[];
  catsLoading: boolean;
  initial?: FinanceExpenseListItem;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}) {
  const dict = useDictionary();
  const locale = useLocale();
  const fx = dict.app.financials;
  const c = fx.crud;
  const isRtl = locale === "ar";

  const [title, setTitle] = useState(initial?.title ?? "");
  const [amount, setAmount] = useState<string>(
    initial ? numberToField(initial.amount) : "",
  );
  // "Today" = the device's local calendar day (was the UTC day).
  const [date, setDate] = useState(
    initial ? initial.date.slice(0, 10) : localToday(),
  );
  const [categoryId, setCategoryId] = useState(initial?.categoryId ?? "");
  const [paymentMethod, setPaymentMethod] = useState<string>(
    initial?.paymentMethod ?? "",
  );
  const [referenceNumber, setReferenceNumber] = useState(
    initial?.referenceNumber ?? "",
  );
  const [note, setNote] = useState(initial?.note ?? "");
  const { pending: submitting, run } = useSubmitLock();
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const categoryOptions = useMemo(
    () => flattenCategories(categories, isRtl, { leavesOnly: true }),
    [categories, isRtl],
  );

  const parsedAmount = parseNumberField(amount, FIN_EXPENSE_AMOUNT_SPEC);
  const dateError = isDateOnly(date) ? undefined : validationText({ code: "INVALID_DATE" }, dict, locale);

  const submit = () => run(async () => {
    setError(null);
    setFieldErrors({});
    setTried(true);
    if (!title.trim()) {
      setError(c.errors.titleRequired);
      return;
    }
    if (!parsedAmount.ok || dateError) return;
    const amt = parsedAmount.value as number;
    if (!categoryId) {
      setError(c.errors.pickCategory);
      return;
    }
    try {
      const body = {
        title: title.trim(),
        amount: amt,
        date: new Date(`${date}T12:00:00.000Z`).toISOString(),
        categoryId,
        paymentMethod: paymentMethod || null,
        referenceNumber: referenceNumber.trim() || null,
        note: note.trim() || null,
      };
      const res =
        mode === "create"
          ? await fetch("/api/financials/expenses", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            })
          : await fetch(`/api/financials/expenses/${initial!.id}`, {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(body),
            });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        setFieldErrors(apiFieldErrors(errBody, dict, locale));
        throw new Error(apiErrorMessage(errBody, c.errors.unknown));
      }
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : c.errors.unknown);
    }
  });

  return (
    <Modal
      isOpen={true}
      onClose={onClose}
      title={
        mode === "create"
          ? fx.expensesPage.newExpense
          : fx.expensesPage.editExpense
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="space-y-4"
      >
        <Input
          label={c.title}
          value={title}
          maxLength={FIN_EXPENSE_LIMITS.title}
          onChange={(e) => setTitle(e.target.value)}
          error={fieldErrors.title}
          required
        />
        <div className="grid grid-cols-2 gap-3">
          <NumberInput
            id="fin-expense-amount"
            spec={FIN_EXPENSE_AMOUNT_SPEC}
            label={c.amount}
            value={amount}
            onValueChange={setAmount}
            showError={tried}
            error={fieldErrors.amount}
            required
          />
          <Input
            type="date"
            label={c.date}
            value={date}
            onChange={(e) => setDate(e.target.value)}
            error={(tried ? dateError : undefined) ?? fieldErrors.date}
            required
          />
        </div>
        <Select
          label={c.category}
          value={categoryId}
          onChange={(e) => setCategoryId(e.target.value)}
          placeholder={
            catsLoading
              ? c.loading
              : c.pickCategory
          }
          options={categoryOptions}
          disabled={catsLoading}
          required
        />
        <div className="grid grid-cols-2 gap-3">
          <Select
            label={c.paymentMethod}
            value={paymentMethod}
            onChange={(e) => setPaymentMethod(e.target.value)}
            placeholder={c.none}
            options={PAYMENT_METHODS.map((m) => ({
              value: m,
              label: paymentLabel(m, c.paymentMethods),
            }))}
          />
          <Input
            label={c.referenceNumber}
            value={referenceNumber}
            maxLength={FIN_EXPENSE_LIMITS.reference}
            dir="ltr"
            onChange={(e) => setReferenceNumber(e.target.value)}
            error={fieldErrors.referenceNumber}
          />
        </div>
        <Input
          label={c.notes}
          value={note}
          maxLength={FIN_EXPENSE_LIMITS.note}
          onChange={(e) => setNote(e.target.value)}
          error={fieldErrors.note}
        />
        {error && (
          <p className="text-sm text-danger">{error}</p>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {c.cancel}
          </Button>
          <Button type="submit" disabled={submitting}>
            {submitting
              ? c.saving
              : mode === "create"
                ? c.create
                : c.save}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function flattenCategories(
  nodes: FinanceCategoryNode[],
  isRtl: boolean,
  opts: { leavesOnly?: boolean } = {},
): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  const walk = (list: FinanceCategoryNode[], parentLabel = "") => {
    for (const node of list) {
      if (node.archivedAt) continue;
      const label = isRtl ? node.nameAr : node.nameEn;
      const fullLabel = parentLabel ? `${parentLabel} › ${label}` : label;
      if (!opts.leavesOnly || node.children.length === 0) {
        out.push({ value: node.id, label: fullLabel });
      }
      if (node.children.length > 0) walk(node.children, fullLabel);
    }
  };
  walk(nodes);
  return out;
}

function paymentLabel(m: string, labels: Record<string, string>): string {
  return labels[m] ?? m;
}

function ForbiddenPanel() {
  const fx = useDictionary().app.financials;
  const title = fx.crud.forbiddenTitle;
  const hint = fx.expensesPage.forbiddenHint;
  return (
    <div className="bg-white rounded-xl border border-border p-8 text-center space-y-2">
      <h3 className="font-semibold text-text-primary">{title}</h3>
      <p className="text-sm text-text-secondary">{hint}</p>
    </div>
  );
}

function ErrorPanel({ message, onRetry }: { message: string; onRetry: () => void }) {
  const dict = useDictionary();
  const t = dict.app.financials.error;
  return (
    <div className="bg-white rounded-xl border border-danger-light p-8 text-center space-y-3">
      <h3 className="font-semibold text-danger">{t.title}</h3>
      <p className="text-sm text-text-secondary">{t.hint}</p>
      <p className="text-xs text-text-secondary font-mono">{message}</p>
      <Button onClick={onRetry}>{t.retry}</Button>
    </div>
  );
}

// `X` imported for the Modal's own close button rendering; not used directly.
void X;
