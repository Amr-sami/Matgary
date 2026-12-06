"use client";

import { useMemo, useState } from "react";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";
import { recordReturn } from "@/lib/api/returns";
import type { Sale } from "@/lib/types";
import { useDictionary } from "@/components/i18n/DictionaryProvider";
import { NumberInput } from "@/components/ui/NumberInput";
import { numberFieldValue, type NumberFieldSpec } from "@/lib/forms/number-field";
import { useSubmitLock } from "@/lib/forms/submit-lock";

// POST /api/returns: returnedQuantity int ≥ 1 (≤ sold, checked by the repo),
// reason ≤ 500.
const RETURN_QTY_SPEC: NumberFieldSpec = { kind: "integer", min: 1 };
const REASON_MAX = 500;

interface ReturnModalProps {
  isOpen: boolean;
  onClose: () => void;
  sale: Sale | null;
  onSuccess: () => void;
  /** Surfaces a failed POST /api/returns (400 / 403 / network) — the
   *  host page feeds it to its Toast. Mirrors SupplierPaymentModal. */
  onError?: (message: string) => void;
}

type ReturnReasonKey = "defect" | "not_liked" | "wrong_size" | "other";

export function ReturnModal({ isOpen, onClose, sale, onSuccess, onError }: ReturnModalProps) {
  const dict = useDictionary();
  const t = dict.app.sales.returnModal;
  const { pending: loading, run } = useSubmitLock();
  const [quantityRaw, setQuantityRaw] = useState("1");
  const parsedQty = numberFieldValue(quantityRaw, RETURN_QTY_SPEC);
  // 0 = invalid (blocks the button); never sent.
  const quantity = typeof parsedQty === "number" ? parsedQty : 0;
  const [reason, setReason] = useState<ReturnReasonKey | "">("");
  const [otherReason, setOtherReason] = useState("");

  const reasonOptions = useMemo(
    () => [
      { value: "defect", label: t.reasons.defect },
      { value: "not_liked", label: t.reasons.not_liked },
      { value: "wrong_size", label: t.reasons.wrong_size },
      { value: "other", label: t.reasons.other },
    ],
    [t.reasons],
  );

  const handleReturn = () => run(async () => {
    if (!sale || quantity < 1 || quantity > sale.quantitySold || !reason) return;
    try {
      const returnReason =
        reason === "other"
          ? otherReason
          : t.reasons[reason as ReturnReasonKey] || "";
      await recordReturn(sale.id, sale.productId, quantity, returnReason);
      onSuccess();
      onClose();
      setQuantityRaw("1");
      setReason("");
      setOtherReason("");
    } catch (error) {
      console.error(error);
      // ApiError.message is the server's localised text for VALIDATION_ERROR.
      onError?.(error instanceof Error && error.message ? error.message : dict.app.common.error);
    }
  });

  if (!sale) return null;

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t.title}>
      <div className="space-y-4">
        <div className="p-4 bg-gray-50 rounded-lg">
          <p className="font-medium" dir="auto">{sale.productName}</p>
          <p className="text-sm text-text-secondary">
            {t.sold.replace("{n}", String(sale.quantitySold))}
          </p>
        </div>

        <NumberInput
          id="return-qty"
          label={t.quantity}
          spec={RETURN_QTY_SPEC}
          value={quantityRaw}
          onValueChange={setQuantityRaw}
          showError
          error={
            quantity > sale.quantitySold
              ? t.maxQuantity.replace("{n}", String(sale.quantitySold))
              : undefined
          }
        />

        <Select
          label={t.reasonLabel}
          options={reasonOptions}
          value={reason}
          onChange={(e) => setReason(e.target.value as ReturnReasonKey | "")}
          placeholder={t.reasonPlaceholder}
        />

        {reason === "other" && (
          <Input
            label={t.otherLabel}
            value={otherReason}
            onChange={(e) => setOtherReason(e.target.value)}
            placeholder={t.otherPlaceholder}
            maxLength={REASON_MAX}
            dir="auto"
          />
        )}

        <div className="flex gap-3 pt-4">
          <Button variant="ghost" onClick={onClose} className="flex-1">
            {dict.app.common.cancel}
          </Button>
          <Button
            onClick={handleReturn}
            disabled={
              loading ||
              quantity < 1 ||
              quantity > sale.quantitySold ||
              !reason ||
              (reason === "other" && !otherReason.trim())
            }
            loading={loading}
            className="flex-1"
          >
            {t.confirm}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
