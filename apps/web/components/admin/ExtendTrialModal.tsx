"use client";

import { NumberInput } from "@/components/ui/NumberInput";
import { numberFieldValue } from "@/lib/forms/number-field";
import { apiErrorMessage } from "@/lib/forms/api-error";
import { ADMIN_REASON_MAX, TRIAL_DAYS_SPEC } from "@/components/admin/trial-fields";
import { useMemo, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";

interface Props {
  isOpen: boolean;
  tenantName: string;
  tenantId: string;
  currentTrialEndsAt: string;
  onClose: () => void;
  onSuccess: () => void | Promise<void>;
  onError: (msg: string) => void;
}

export function ExtendTrialModal({
  isOpen,
  tenantName,
  tenantId,
  currentTrialEndsAt,
  onClose,
  onSuccess,
  onError,
}: Props) {
  const dict = useDictionary();
  const locale = useLocale();
  const t = dict.app.admin.tenants.detail.actions.extendModal;
  const dateLocale = locale === "ar" ? "ar-EG" : "en-US";

  const [days, setDays] = useState<string>("14");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const previewDate = useMemo(() => {
    const n = numberFieldValue(days, TRIAL_DAYS_SPEC);
    if (n == null) return null;
    // Mirror server behaviour in lib/admin/tenant-actions.ts extendTrial:
    // an already-expired trial gets a fresh N days from now, not from the
    // stale past date.
    const base = Math.max(Date.now(), new Date(currentTrialEndsAt).getTime());
    return new Date(base + n * 24 * 60 * 60 * 1000);
  }, [days, currentTrialEndsAt]);

  const submit = async () => {
    if (submitting) return;
    const n = numberFieldValue(days, TRIAL_DAYS_SPEC);
    if (n == null) {
      onError(t.daysLabel);
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch(`/api/admin/tenants/${tenantId}/extend-trial`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ days: n, reason: reason.trim() || null }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        if (j.error === "NOT_TRIALING") {
          onError(t.errorNotTrialing);
        } else {
          onError(apiErrorMessage(j, t.errorGeneric));
        }
        return;
      }
      setReason("");
      await onSuccess();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t.title}>
      <div className="space-y-3">
        <p className="text-sm text-text-secondary">{t.intro}</p>
        <p className="text-xs text-text-secondary" dir="auto">
          {tenantName}
        </p>
        <div className="bg-bg-main/40 rounded-lg p-3 text-xs space-y-1">
          <p>
            <span className="text-text-secondary">{t.currentLabel}: </span>
            <span className="font-medium" dir="ltr">
              {new Date(currentTrialEndsAt).toLocaleDateString(dateLocale)}
            </span>
          </p>
          {previewDate && (
            <p>
              <span className="text-text-secondary">{t.previewLabel}: </span>
              <span className="font-medium text-accent" dir="ltr">
                {previewDate.toLocaleDateString(dateLocale)}
              </span>
            </p>
          )}
        </div>
        <NumberInput
          id="trial-days"
          label={t.daysLabel}
          spec={TRIAL_DAYS_SPEC}
          value={days}
          onValueChange={setDays}
        />
        <div>
          <label className="block text-xs font-medium text-text-secondary mb-1">
            {t.reasonLabel}
          </label>
          <textarea
            rows={2}
            dir="auto"
            placeholder={t.reasonPlaceholder}
            value={reason}
            maxLength={ADMIN_REASON_MAX}
            onChange={(e) => setReason(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border border-border bg-white text-sm focus:outline-none focus:ring-2 focus:ring-accent resize-none"
          />
        </div>
        <div className="flex gap-2 justify-end pt-2 border-t border-border">
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {t.cancel}
          </Button>
          <Button onClick={submit} loading={submitting}>
            {t.confirm}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
