"use client";

import { useEffect, useState } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import type { SupplierDescriptor } from "@/lib/types";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { emailIssue } from "@/lib/forms/phone";
import { validationText } from "@/lib/forms/messages";
import { apiErrorMessage, apiFieldErrors } from "@/lib/forms/api-error";
import { useSubmitLock } from "@/lib/forms/submit-lock";

/** Server maxima (POST/PATCH /api/suppliers). The phone stays free text
 *  server-side (undefined rules 13/14: mobile or landline, not normalised). */
export const SUPPLIER_LIMITS = { name: 120, phone: 40, email: 120, address: 255, notes: 2000 } as const;

interface Props {
  isOpen: boolean;
  onClose: () => void;
  /** When provided, the modal acts as edit; otherwise it's create. */
  supplier?: SupplierDescriptor | null;
  onSaved: (id: string) => void;
  onError: (message: string) => void;
}

export function SupplierFormModal({ isOpen, onClose, supplier, onSaved, onError }: Props) {
  const dict = useDictionary();
  const locale = useLocale();
  const t = dict.app.suppliers.form;
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [address, setAddress] = useState("");
  const [notes, setNotes] = useState("");
  const { pending: submitting, run } = useSubmitLock();
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!isOpen) return;
    setName(supplier?.name ?? "");
    setPhone(supplier?.phone ?? "");
    setEmail(supplier?.email ?? "");
    setAddress(supplier?.address ?? "");
    setNotes(supplier?.notes ?? "");
    setFieldErrors({});
  }, [isOpen, supplier]);

  const emailCode = emailIssue(email);
  const emailError = emailCode
    ? validationText({ code: emailCode }, dict, locale)
    : fieldErrors.email;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || emailCode) return;
    void run(async () => {
      setFieldErrors({});
      const payload = {
        name: name.trim(),
        phone: phone.trim() || null,
        email: email.trim() || null,
        address: address.trim() || null,
        notes: notes.trim() || null,
      };
      const url = supplier ? `/api/suppliers/${supplier.id}` : "/api/suppliers";
      const method = supplier ? "PATCH" : "POST";
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        setFieldErrors(apiFieldErrors(json, dict, locale));
        onError(apiErrorMessage(json, t.errors.saveFailed));
        return;
      }
      const data = supplier ? { id: supplier.id } : await res.json();
      onSaved(data.id);
      onClose();
    });
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={supplier ? t.editTitle : t.createTitle}>
      <form onSubmit={submit} className="space-y-4">
        <Input
          label={t.name}
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={SUPPLIER_LIMITS.name}
          error={fieldErrors.name}
          required
          autoFocus
        />
        <Input
          label={t.phone}
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          dir="ltr"
          maxLength={SUPPLIER_LIMITS.phone}
          error={fieldErrors.phone}
        />
        <Input
          label={t.email}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          dir="ltr"
          maxLength={SUPPLIER_LIMITS.email}
          error={emailError}
        />
        <Input
          label={t.address}
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          maxLength={SUPPLIER_LIMITS.address}
          error={fieldErrors.address}
        />
        <div>
          <label className="block text-sm font-medium text-text-secondary mb-1.5">
            {t.notes}
          </label>
          <textarea
            dir="auto"
            rows={3}
            value={notes}
            maxLength={SUPPLIER_LIMITS.notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full px-4 py-2.5 rounded-lg border border-border bg-white text-text-primary placeholder:text-text-secondary focus:outline-none focus:ring-2 focus:ring-accent focus:border-transparent transition-colors resize-none"
          />
        </div>
        <div className="flex gap-2 justify-end pt-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={submitting}>
            {t.cancel}
          </Button>
          <Button type="submit" disabled={!name.trim() || !!emailCode || submitting}>
            {submitting ? t.saving : supplier ? t.save : t.add}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
