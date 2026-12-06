// /insights/financials/money-movements — real CRUD (final slice).
//
// These movements are deliberately NEVER folded into P&L. The page makes
// that split visible: a Money-In vs Money-Out summary at the top, and a
// clear "not profit, not expense" note in the empty/explainer card.

"use client";

import { useMemo, useState } from "react";
import { Plus } from "@/lib/icons";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { Modal } from "@/components/ui/Modal";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/EmptyState";
import { formatCurrency } from "@/lib/i18n/format";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { NumberInput } from "@/components/ui/NumberInput";
import { parseNumberField, type NumberFieldSpec } from "@/lib/forms/number-field";
import { apiErrorMessage, apiFieldErrors } from "@/lib/forms/api-error";
import { isDateOnly, localToday } from "@/lib/forms/dates";
import { validationText } from "@/lib/forms/messages";
import { useSubmitLock } from "@/lib/forms/submit-lock";
import {
  MONEY_MOVEMENT_KINDS,
  useMoneyMovements,
  type MoneyMovementKind,
  type MoneyMovementRow,
} from "@/hooks/useFinancials";

const PAYMENT_METHODS = ["cash", "instapay", "wallet", "card", "other"] as const;

/** POST /api/financials/money-movements: amount ≥ 0 (0 stays valid — server
 *  rule, undefined rule 6), description ≤ 500. */
const MOVEMENT_AMOUNT_SPEC: NumberFieldSpec = { kind: "money" };
const DESCRIPTION_MAX = 500;

export default function FinancialsMoneyMovementsPage() {
  const dict = useDictionary();
  const locale = useLocale();
  const t = dict.app.financials;
  const fx = dict.app.financials;
  const c = fx.crud;
  const kinds = fx.movementsPage.kinds as Record<string, string>;

  const [kindFilter, setKindFilter] = useState<string>("");
  const [status, setStatus] = useState<"active" | "voided" | "any">("active");

  const { data, loading, error, forbidden, refresh } = useMoneyMovements({
    kind: (kindFilter || undefined) as MoneyMovementKind | undefined,
    status,
  });

  const [createOpen, setCreateOpen] = useState(false);
  const [voidTarget, setVoidTarget] = useState<MoneyMovementRow | null>(null);

  async function handleVoid() {
    if (!voidTarget) return;
    try {
      const res = await fetch(
        `/api/financials/money-movements/${voidTarget.id}/void`,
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
      console.error("[finance] void movement failed:", err);
    }
  }

  const totals = useMemo(() => {
    const active = data?.data.filter((m) => !m.voidedAt) ?? [];
    return {
      moneyIn: active.filter((m) => m.direction === "in").reduce((s, m) => s + m.amount, 0),
      moneyOut: active.filter((m) => m.direction === "out").reduce((s, m) => s + m.amount, 0),
    };
  }, [data]);

  return (
    <div className="space-y-4">
      {/* Explainer strip — Money Movements are NOT P&L. */}
      <div className="rounded-xl border border-border bg-white p-4 text-sm text-text-secondary">
        {fx.movementsPage.explainer}
      </div>

      {/* Toolbar */}
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-[200px]">
          <Select
            label={c.kind}
            value={kindFilter}
            onChange={(e) => setKindFilter(e.target.value)}
            placeholder={c.allKinds}
            options={MONEY_MOVEMENT_KINDS.map((k) => ({
              value: k,
              label: kindLabel(k, kinds),
            }))}
          />
        </div>
        <div className="w-[180px]">
          <Select
            label={c.status}
            value={status}
            onChange={(e) => setStatus(e.target.value as "active" | "voided" | "any")}
            options={[
              { value: "active", label: c.statusActive },
              { value: "voided", label: c.statusVoided },
              { value: "any", label: c.statusAll },
            ]}
          />
        </div>
        <Button onClick={() => setCreateOpen(true)} className="ms-auto whitespace-nowrap">
          <Plus className="w-4 h-4 me-1" />
          {fx.movementsPage.newMovement}
        </Button>
      </div>

      {/* Totals — honest split, no "net" because that would imply P&L. */}
      {data && data.data.length > 0 && (
        <div className="grid grid-cols-2 gap-4">
          <div className="rounded-xl border border-border bg-white p-5">
            <div className="text-xs uppercase tracking-wider text-text-secondary font-semibold">
              {t.kpi.moneyIn}
            </div>
            <div className="mt-2 text-xl font-bold tabular-nums">
              {formatCurrency(totals.moneyIn, locale)}
            </div>
          </div>
          <div className="rounded-xl border border-border bg-white p-5">
            <div className="text-xs uppercase tracking-wider text-text-secondary font-semibold">
              {t.kpi.moneyOut}
            </div>
            <div className="mt-2 text-xl font-bold tabular-nums">
              {formatCurrency(totals.moneyOut, locale)}
            </div>
          </div>
        </div>
      )}

      {/* List */}
      {forbidden ? (
        <ForbiddenPanel />
      ) : loading && !data ? (
        <PageSkeleton rows={6} />
      ) : error && !data ? (
        <ErrorPanel message={error} onRetry={refresh} />
      ) : !data || data.data.length === 0 ? (
        <EmptyState type="sales" message={t.empty.hint} />
      ) : (
        <div className="rounded-xl border border-border bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-bg-main text-text-secondary text-xs uppercase">
                <tr>
                  <th className="text-start px-4 py-3">
                    {c.date}
                  </th>
                  <th className="text-start px-4 py-3">
                    {c.kind}
                  </th>
                  <th className="text-start px-4 py-3">
                    {c.descriptionColumn}
                  </th>
                  <th className="text-end px-4 py-3">
                    {c.direction}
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
                      (row.voidedAt ? "opacity-50" : "")
                    }
                  >
                    <td className="px-4 py-3 whitespace-nowrap tabular-nums">
                      {new Date(row.occurredAt).toLocaleDateString(
                        locale === "ar" ? "ar-EG" : "en-GB",
                        { year: "numeric", month: "short", day: "2-digit" },
                      )}
                    </td>
                    <td className="px-4 py-3">{kindLabel(row.kind, kinds)}</td>
                    <td className="px-4 py-3 text-text-secondary">
                      {row.description || "—"}
                    </td>
                    <td className="px-4 py-3 text-end">
                      <Badge variant={row.direction === "in" ? "sold" : "other"}>
                        {row.direction === "in"
                          ? c.directionIn
                          : c.directionOut}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 text-end tabular-nums font-medium">
                      {formatCurrency(row.amount, locale)}
                    </td>
                    <td className="px-4 py-3 text-end whitespace-nowrap">
                      {row.voidedAt ? (
                        <Badge variant="other">
                          {c.statusVoided}
                        </Badge>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setVoidTarget(row)}
                          className="text-xs px-2 py-1 rounded border border-border hover:border-danger hover:text-danger"
                        >
                          {c.void}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {createOpen && (
        <MovementFormModal
          onClose={() => setCreateOpen(false)}
          onSaved={async () => {
            setCreateOpen(false);
            await refresh();
          }}
        />
      )}

      {voidTarget && (
        <ConfirmDialog
          isOpen={true}
          onClose={() => setVoidTarget(null)}
          onConfirm={handleVoid}
          title={fx.movementsPage.voidTitle}
          message={
            fx.movementsPage.voidMessage
          }
          confirmText={fx.movementsPage.voidConfirm}
          variant="danger"
        />
      )}
    </div>
  );
}

function MovementFormModal({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}) {
  const dict = useDictionary();
  const locale = useLocale();
  const fx = dict.app.financials;
  const c = fx.crud;
  const kinds = fx.movementsPage.kinds as Record<string, string>;
  const [kind, setKind] = useState<MoneyMovementKind>("owner_deposit");
  const [amount, setAmount] = useState("");
  // "Today" = the device's local calendar day (was the UTC day).
  const [date, setDate] = useState(localToday);
  const [paymentMethod, setPaymentMethod] = useState("");
  const [description, setDescription] = useState("");
  const { pending: submitting, run } = useSubmitLock();
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const parsedAmount = parseNumberField(amount, MOVEMENT_AMOUNT_SPEC);
  const dateError = isDateOnly(date) ? undefined : validationText({ code: "INVALID_DATE" }, dict, locale);

  const submit = () => run(async () => {
    setError(null);
    setFieldErrors({});
    setTried(true);
    if (!parsedAmount.ok || dateError) return;
    const amt = parsedAmount.value as number;
    try {
      const res = await fetch("/api/financials/money-movements", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind,
          amount: amt,
          occurredAt: new Date(`${date}T12:00:00.000Z`).toISOString(),
          description: description.trim() || null,
          paymentMethod: paymentMethod || null,
        }),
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
      title={fx.movementsPage.formTitle}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="space-y-4"
      >
        <Select
          label={c.kind}
          value={kind}
          onChange={(e) => setKind(e.target.value as MoneyMovementKind)}
          options={MONEY_MOVEMENT_KINDS.map((k) => ({
            value: k,
            label: kindLabel(k, kinds),
          }))}
          required
        />
        <div className="grid grid-cols-2 gap-3">
          <NumberInput
            id="money-movement-amount"
            spec={MOVEMENT_AMOUNT_SPEC}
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
            error={(tried ? dateError : undefined) ?? fieldErrors.occurredAt}
            required
          />
        </div>
        <Select
          label={c.paymentMethod}
          value={paymentMethod}
          onChange={(e) => setPaymentMethod(e.target.value)}
          placeholder={c.none}
          options={PAYMENT_METHODS.map((m) => ({
            value: m,
            label: (c.paymentMethods as Record<string, string>)[m] ?? m,
          }))}
        />
        <Input
          label={c.description}
          value={description}
          maxLength={DESCRIPTION_MAX}
          onChange={(e) => setDescription(e.target.value)}
          error={fieldErrors.description}
        />
        {error && <p className="text-sm text-danger">{error}</p>}
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {c.cancel}
          </Button>
          <Button type="submit" disabled={submitting}>
            {submitting
              ? c.saving
              : c.create}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function kindLabel(k: MoneyMovementKind, labels: Record<string, string>): string {
  return labels[k] ?? k;
}

function ForbiddenPanel() {
  const fx = useDictionary().app.financials;
  const title = fx.crud.forbiddenTitle;
  const hint = fx.movementsPage.forbiddenHint;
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
