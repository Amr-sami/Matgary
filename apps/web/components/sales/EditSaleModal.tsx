"use client";

import { useEffect, useState } from "react";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { updateSale } from "@/lib/api/sales";
import type { Sale, DiscountType } from "@/lib/types";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { formatCurrency } from "@/lib/i18n/format";
import { NumberInput } from "@/components/ui/NumberInput";
import { numberFieldValue, numberToField, type NumberFieldSpec } from "@/lib/forms/number-field";
import { validationText, type ValidationDict } from "@/lib/forms/messages";
import { ApiError, apiFieldErrors } from "@/lib/forms/api-error";
import { isDateOnly, localDateString, localToday } from "@/lib/forms/dates";
import { useSubmitLock } from "@/lib/forms/submit-lock";
import { discountSpec, editSaleFieldForPath, SALE_LIMITS } from "./sale-form-validation";

// PATCH /api/sales/[id]: quantitySold int ≥ 1, pricePerUnit ≥ 0,
// discountValue ≥ 0 (percentage ≤ 100), note ≤ 500.
const QTY_SPEC: NumberFieldSpec = { kind: "integer", min: 1 };
const PRICE_SPEC: NumberFieldSpec = { kind: "money" };

interface EditSaleModalProps {
  isOpen: boolean;
  onClose: () => void;
  sale: Sale | null;
  /**
   * Called AFTER the PATCH commits. The parent normally refreshes the
   * sales list here. The modal awaits the returned promise (if any)
   * before closing, so the loading spinner stays visible until the
   * refresh has landed — the row shows the new values the instant the
   * modal disappears, not 50–200 ms later.
   */
  onSuccess: () => void | Promise<void>;
}

export function EditSaleModal({ isOpen, onClose, sale, onSuccess }: EditSaleModalProps) {
  const dict = useDictionary();
  const locale = useLocale();
  const t = dict.app.sales.editModal;
  // Typed strings, parsed with the shared rules (junk is an error, not 0).
  const [quantityRaw, setQuantityRaw] = useState("1");
  const [priceRaw, setPriceRaw] = useState("0");
  const [discountType, setDiscountType] = useState<DiscountType>("percentage");
  const [discountRaw, setDiscountRaw] = useState("");
  const [note, setNote] = useState("");
  const [date, setDate] = useState("");
  const { pending: loading, run } = useSubmitLock();
  const [submitTried, setSubmitTried] = useState(false);
  const [serverFields, setServerFields] = useState<Record<string, string>>({});

  useEffect(() => {
    if (sale && isOpen) {
      setQuantityRaw(numberToField(sale.quantitySold));
      setPriceRaw(numberToField(sale.pricePerUnit));
      setDiscountType(sale.discountType || "percentage");
      setDiscountRaw(sale.discountValue ? numberToField(sale.discountValue) : "");
      setNote(sale.note || "");
      // The LOCAL calendar day of the sale (was the UTC day).
      setDate(localDateString(new Date(sale.saleDate)));
      setSubmitTried(false);
      setServerFields({});
    }
  }, [sale, isOpen]);

  if (!sale) return null;

  const quantityValue = numberFieldValue(quantityRaw, QTY_SPEC);
  const priceValue = numberFieldValue(priceRaw, PRICE_SPEC);
  // Display math uses 0 for a field that does not parse; save is blocked.
  const quantity = typeof quantityValue === "number" ? quantityValue : 0;
  const pricePerUnit = typeof priceValue === "number" ? priceValue : 0;
  const discSpec = discountSpec(discountType, quantity * pricePerUnit);
  const discountParsed = numberFieldValue(discountRaw, discSpec);
  const discountValue = typeof discountParsed === "number" ? discountParsed : 0;
  const today = localToday();
  const dateErr = !isDateOnly(date)
    ? validationText({ code: "INVALID_DATE" }, dict as unknown as ValidationDict, locale)
    : date > today
      ? dict.common.forms.futureDate
      : undefined;
  const noteErr =
    note.length > SALE_LIMITS.noteMax
      ? validationText({ code: "TOO_LONG", max: SALE_LIMITS.noteMax }, dict as unknown as ValidationDict, locale)
      : undefined;
  const formValid =
    typeof quantityValue === "number" &&
    typeof priceValue === "number" &&
    discountParsed !== undefined &&
    !dateErr &&
    !noteErr;

  const subtotal = quantity * pricePerUnit;
  const discountAmount =
    discountValue > 0
      ? discountType === "percentage"
        ? Math.round((subtotal * discountValue) / 100)
        : Math.min(discountValue, subtotal)
      : 0;
  const totalPrice = subtotal - discountAmount;

  const handleSave = () => run(async () => {
    setSubmitTried(true);
    setServerFields({});
    if (!formValid) return;
    try {
      // Only send saleDate if the user actually changed the date input —
      // sending it unconditionally normalises the time-of-day to 12:00
      // local, which shifts the row in any "newest-first" sort. Users
      // perceived this as the row "disappearing" after a simple price
      // edit because it moved down the list by a few hours.
      const originalDate = localDateString(new Date(sale.saleDate));
      const dateChanged = date !== "" && date !== originalDate;
      const parsed = dateChanged
        ? new Date(`${date}T12:00:00`)
        : undefined;
      await updateSale(sale.id, {
        quantitySold: quantity,
        pricePerUnit,
        discountType: discountValue > 0 ? discountType : null,
        discountValue: discountValue > 0 ? discountValue : null,
        note,
        saleDate: parsed,
      });
      // Await the parent's refresh BEFORE closing so the underlying row
      // already shows the new values when the modal disappears. Without
      // the await the modal closed first, leaving the row briefly stale
      // — users perceived "nothing happened" and reloaded the page.
      await onSuccess();
      onClose();
    } catch (e: any) {
      if (e instanceof ApiError && e.fields.length > 0) {
        setServerFields(apiFieldErrors(e.body, dict as unknown as ValidationDict, locale, editSaleFieldForPath));
      }
      // ApiError.message is the server's localised text for VALIDATION_ERROR.
      alert(e.message || t.error);
    }
  });

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={t.title.replace("{productName}", sale.productName)}
    >
      <div className="space-y-4">
        {/* Side-by-side so quantity and unit price are visually distinct
            — stacked inputs in a narrow modal were easy to confuse when
            both are numeric. Each carries its ORIGINAL value as a hint
            so the cashier can see what they're changing from. */}
        <div className="grid grid-cols-2 gap-3">
          <NumberInput
            id="edit-sale-qty"
            label={t.quantity}
            spec={QTY_SPEC}
            value={quantityRaw}
            onValueChange={setQuantityRaw}
            placeholder={String(sale.quantitySold)}
            showError={submitTried}
            error={serverFields.quantity}
          />
          <NumberInput
            id="edit-sale-price"
            label={t.unitPrice}
            spec={PRICE_SPEC}
            value={priceRaw}
            onValueChange={setPriceRaw}
            placeholder={String(sale.pricePerUnit)}
            showError={submitTried}
            error={serverFields.price}
          />
        </div>
        {/* "Before" hint — explicit so the user can verify what's being
            changed against the original. Hidden when nothing's been
            touched yet. */}
        {(quantity !== sale.quantitySold || pricePerUnit !== sale.pricePerUnit) && (
          <p className="text-xs text-text-secondary -mt-2">
            {t.original}:&nbsp;
            <span dir="ltr">
              {sale.quantitySold} × {formatCurrency(sale.pricePerUnit, locale)}{" "}
              = {formatCurrency(sale.quantitySold * sale.pricePerUnit, locale)}
            </span>
          </p>
        )}
        <div className="space-y-2 p-3 bg-gray-50 rounded-lg">
          <div className="flex rounded-lg overflow-hidden border border-border">
            <button
              type="button"
              onClick={() => setDiscountType("percentage")}
              className={`flex-1 py-2 text-sm ${
                discountType === "percentage"
                  ? "bg-accent text-white"
                  : "bg-white text-text-secondary"
              }`}
            >
              {t.discountPercent}
            </button>
            <button
              type="button"
              onClick={() => setDiscountType("fixed")}
              className={`flex-1 py-2 text-sm ${
                discountType === "fixed"
                  ? "bg-accent text-white"
                  : "bg-white text-text-secondary"
              }`}
            >
              {t.discountFixed}
            </button>
          </div>
          <NumberInput
            id="edit-sale-discount"
            label={t.discountValue}
            spec={discSpec}
            value={discountRaw}
            onValueChange={setDiscountRaw}
            placeholder="0"
            showError={submitTried}
            error={serverFields.discount}
          />
        </div>
        <div>
          <label className="block text-sm text-text-secondary mb-1.5">{t.saleDate}</label>
          <input
            type="date"
            value={date}
            max={today}
            onChange={(e) => setDate(e.target.value)}
            aria-invalid={dateErr || serverFields.date ? true : undefined}
            className={`w-full px-3 py-2 rounded-lg border bg-white text-sm ${
              dateErr || serverFields.date ? "border-danger" : "border-border"
            }`}
          />
          {(dateErr || serverFields.date) && (
            <p role="alert" className="mt-1 text-xs text-danger">
              {dateErr ?? serverFields.date}
            </p>
          )}
        </div>
        <Input
          label={t.note}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={SALE_LIMITS.noteMax}
          dir="auto"
          error={noteErr ?? serverFields.note}
        />

        <div className="p-3 bg-accent-light rounded-lg text-sm space-y-1">
          <div className="flex justify-between">
            <span className="text-text-secondary">{t.totals.subtotal}</span>
            <span>{formatCurrency(subtotal, locale)}</span>
          </div>
          {discountAmount > 0 && (
            <div className="flex justify-between text-danger">
              <span>{t.totals.discount}</span>
              <span>- {formatCurrency(discountAmount, locale)}</span>
            </div>
          )}
          <div className="flex justify-between font-bold border-t border-accent/20 pt-1">
            <span>{t.totals.total}</span>
            <span className="text-accent">{formatCurrency(totalPrice, locale)}</span>
          </div>
        </div>

        <div className="flex gap-3 pt-2">
          <Button variant="ghost" onClick={onClose} className="flex-1">
            {dict.app.common.cancel}
          </Button>
          <Button onClick={handleSave} loading={loading} disabled={loading} className="flex-1">
            {t.save}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
