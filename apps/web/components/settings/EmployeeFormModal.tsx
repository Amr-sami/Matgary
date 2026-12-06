"use client";

import { useEffect, useState } from "react";
import { Save, Plus, ShieldCheck, IdentificationCard, MapPin, Phone, Store } from "@/lib/icons";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { PasswordInput } from "../ui/PasswordInput";
import { PhotoUploadZone } from "./PhotoUploadZone";
import { LEVEL_PERMISSIONS, type Permission } from "@/lib/permissions";
import { LevelPicker } from "@/components/team/LevelPicker";
import { useBranches } from "@/hooks/useBranches";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { validationText, type ValidationIssue } from "@/lib/forms/messages";
import { apiErrorMessage, apiFieldErrors } from "@/lib/forms/api-error";
import { useSubmitLock } from "@/lib/forms/submit-lock";
import {
  EMPLOYEE_LIMITS,
  employeeIssues,
  hasIssues,
  nationalIdTyping,
  type EmployeeField,
} from "@/components/team/form-rules";

export interface EmployeeFormMember {
  userId: string;
  username: string;
  displayName: string;
  permissions: Permission[];
  phone: string | null;
  nationalId: string | null;
  address: string | null;
  profilePhotoPath: string | null;
  idPhotoPath: string | null;
  branchId: string | null;
}

type ToastFn = (t: { type: "success" | "error"; message: string }) => void;

interface Props {
  isOpen: boolean;
  /** Member to edit; null = create mode. */
  member: EmployeeFormMember | null;
  /** Tenant slug shown next to the username in create mode. */
  slug: string;
  onClose: () => void;
  onSaved: (created?: { loginEmail: string; password: string }) => Promise<void>;
  onToast: ToastFn;
}

interface PendingPhoto {
  file: File;
  previewUrl: string;
}

const sectionTitle = "text-xs font-semibold uppercase tracking-wide text-text-secondary mb-3";

export function EmployeeFormModal({ isOpen, member, slug, onClose, onSaved, onToast }: Props) {
  const dict = useDictionary();
  const locale = useLocale();
  const t = dict.app.employeeForm;
  const isEdit = !!member;
  const lock = useSubmitLock();
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<EmployeeField, string>>>({});
  const issueText = (i: ValidationIssue | undefined) => (i ? validationText(i, dict, locale) : undefined);

  // Field state
  const [displayName, setDisplayName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [phone, setPhone] = useState("");
  const [nationalId, setNationalId] = useState("");
  const [address, setAddress] = useState("");
  const [perms, setPerms] = useState<Permission[]>(() => [...LEVEL_PERMISSIONS.cashier]);
  const [branchId, setBranchId] = useState<string>("");
  const { branches } = useBranches();

  const [profilePath, setProfilePath] = useState<string | null>(null);
  const [profilePending, setProfilePending] = useState<PendingPhoto | null>(null);
  const [idPath, setIdPath] = useState<string | null>(null);
  const [idPending, setIdPending] = useState<PendingPhoto | null>(null);
  const [profileUploading, setProfileUploading] = useState(false);
  const [idUploading, setIdUploading] = useState(false);

  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    if (member) {
      setDisplayName(member.displayName);
      setUsername(member.username);
      setPassword("");
      setPhone(member.phone ?? "");
      setNationalId(member.nationalId ?? "");
      setAddress(member.address ?? "");
      setPerms(member.permissions);
      setBranchId(member.branchId ?? "");
      setProfilePath(member.profilePhotoPath);
      setIdPath(member.idPhotoPath);
    } else {
      setDisplayName("");
      setUsername("");
      setPassword("");
      setPhone("");
      setNationalId("");
      setAddress("");
      setPerms([...LEVEL_PERMISSIONS.cashier]);
      const primary = branches.find((b) => b.isPrimary)?.id;
      setBranchId(primary ?? branches[0]?.id ?? "");
      setProfilePath(null);
      setIdPath(null);
    }
    setProfilePending(null);
    setIdPending(null);
    setFieldErrors({});
  }, [isOpen, member, branches]);

  useEffect(() => {
    return () => {
      if (profilePending) URL.revokeObjectURL(profilePending.previewUrl);
      if (idPending) URL.revokeObjectURL(idPending.previewUrl);
    };
  }, [profilePending, idPending]);

  const pickPhoto = (kind: "profile" | "id", file: File) => {
    const previewUrl = URL.createObjectURL(file);
    if (kind === "profile") {
      if (profilePending) URL.revokeObjectURL(profilePending.previewUrl);
      setProfilePending({ file, previewUrl });
    } else {
      if (idPending) URL.revokeObjectURL(idPending.previewUrl);
      setIdPending({ file, previewUrl });
    }
  };

  const clearPhoto = (kind: "profile" | "id") => {
    if (kind === "profile") {
      if (profilePending) URL.revokeObjectURL(profilePending.previewUrl);
      setProfilePending(null);
      setProfilePath(null);
    } else {
      if (idPending) URL.revokeObjectURL(idPending.previewUrl);
      setIdPending(null);
      setIdPath(null);
    }
  };

  const uploadPending = async (
    file: File,
    setUploading: (v: boolean) => void,
  ): Promise<string | null> => {
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/uploads/team", { method: "POST", body: fd });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        onToast({ type: "error", message: apiErrorMessage(json, t.errors.uploadFailed) });
        return null;
      }
      const json = await res.json();
      return json.path as string;
    } finally {
      setUploading(false);
    }
  };

  const submit = () => lock.run(doSubmit);

  const doSubmit = async () => {
    // Inline field errors (limits mirror POST /api/team). The phone must be a
    // valid Egyptian mobile: the server silently stores an invalid one as
    // null (undefined rule 13), so the form says so before submit.
    const issues = employeeIssues({ isEdit, displayName, username, password, phone, nationalId, address });
    const nextErrors: Partial<Record<EmployeeField, string>> = {};
    for (const [k, v] of Object.entries(issues)) {
      if (v && v.code !== "REQUIRED") nextErrors[k as EmployeeField] = issueText(v);
    }
    setFieldErrors(nextErrors);
    if (!displayName.trim()) {
      onToast({ type: "error", message: t.errors.nameRequired });
      return;
    }
    if (!isEdit && (!username.trim() || password.length < 8)) {
      onToast({ type: "error", message: t.errors.credentialsRequired });
      return;
    }
    if (!phone.trim() || !nationalId.trim() || !address.trim()) {
      onToast({ type: "error", message: t.errors.identityRequired });
      return;
    }
    if (hasIssues(issues)) {
      onToast({ type: "error", message: dict.common.forms.fixErrors });
      return;
    }

    setSubmitting(true);
    try {
      let resolvedProfile = profilePath;
      let resolvedId = idPath;

      if (profilePending) {
        const p = await uploadPending(profilePending.file, setProfileUploading);
        if (!p) {
          setSubmitting(false);
          return;
        }
        resolvedProfile = p;
      }
      if (idPending) {
        const p = await uploadPending(idPending.file, setIdUploading);
        if (!p) {
          setSubmitting(false);
          return;
        }
        resolvedId = p;
      }

      if (isEdit) {
        const res = await fetch(`/api/team/${member!.userId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            displayName: displayName.trim(),
            permissions: perms,
            phone: phone.trim() || null,
            nationalId: nationalId.trim() || null,
            address: address.trim() || null,
            profilePhotoPath: resolvedProfile,
            idPhotoPath: resolvedId,
            branchId,
          }),
        });
        if (!res.ok) {
          const json = await res.json().catch(() => ({}));
          setFieldErrors(apiFieldErrors(json, dict, locale) as Partial<Record<EmployeeField, string>>);
          onToast({ type: "error", message: apiErrorMessage(json, t.errors.saveFailed) });
          return;
        }
        await onSaved();
        onClose();
      } else {
        const res = await fetch("/api/team", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            username: username.trim(),
            displayName: displayName.trim(),
            password,
            permissions: perms,
            phone: phone.trim() || null,
            nationalId: nationalId.trim() || null,
            address: address.trim() || null,
            profilePhotoPath: resolvedProfile,
            idPhotoPath: resolvedId,
            branchId,
          }),
        });
        if (!res.ok) {
          const json = await res.json().catch(() => ({}));
          setFieldErrors(apiFieldErrors(json, dict, locale) as Partial<Record<EmployeeField, string>>);
          onToast({ type: "error", message: apiErrorMessage(json, t.errors.addFailed) });
          return;
        }
        const json = await res.json();
        await onSaved({ loginEmail: json.loginEmail, password });
        onClose();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={isEdit ? t.editTitle : t.createTitle}
      className="max-w-2xl"
    >
      <div className="space-y-6">
        {/* Section 1: Basic info */}
        <section>
          <h3 className={sectionTitle}>{t.basicSection}</h3>
          {/* Stack name + username vertically — the username's @slug suffix
              clipped input text when the two were side-by-side on narrow
              modal widths. */}
          <div className="space-y-3">
            <Input
              label={t.nameLabel}
              placeholder={t.namePlaceholder}
              value={displayName}
              maxLength={EMPLOYEE_LIMITS.displayName}
              error={fieldErrors.displayName}
              onChange={(e) => setDisplayName(e.target.value)}
            />

            {!isEdit ? (
              <div>
                <label className="block text-sm font-medium text-text-secondary mb-1.5">
                  {t.usernameLabel}
                </label>
                {/* dir="ltr" on the wrapper so flex order matches DOM order
                    even inside the RTL Arabic shell — input on the left, the
                    @slug suffix on the right. */}
                <div dir="ltr" className="flex items-center gap-1 bg-white border border-border rounded-lg overflow-hidden focus-within:ring-2 focus-within:ring-accent">
                  <input
                    type="text"
                    dir="ltr"
                    placeholder={t.usernamePlaceholder}
                    maxLength={EMPLOYEE_LIMITS.username}
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    aria-invalid={fieldErrors.username ? true : undefined}
                    value={username}
                    onChange={(e) =>
                      setUsername(
                        e.target.value.replace(/[^a-z0-9._-]/gi, "").toLowerCase(),
                      )
                    }
                    className="flex-1 px-3 py-2.5 bg-transparent focus:outline-none text-text-primary"
                  />
                  <span className="px-3 py-2.5 text-text-secondary bg-bg-main text-sm">
                    @{slug}
                  </span>
                </div>
                {fieldErrors.username && <p className="mt-1 text-xs text-danger">{fieldErrors.username}</p>}
              </div>
            ) : (
              <Input
                label={t.usernameLabelDisabled}
                value={`${username}@${slug}`}
                disabled
                dir="ltr"
              />
            )}
          </div>

          {!isEdit && (
            <div className="mt-3">
              <PasswordInput
                label={t.passwordLabel}
                placeholder={t.passwordPlaceholder}
                value={password}
                maxLength={EMPLOYEE_LIMITS.password}
                error={fieldErrors.password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
          )}
        </section>

        {/* Section 2: Identity */}
        <section className="pt-4 border-t border-border">
          <h3 className={sectionTitle}>{t.identitySection}</h3>
          <div className="grid md:grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-text-secondary mb-1.5">
                <Phone className="w-3.5 h-3.5 inline-block me-1" />
                {t.phoneLabel}
              </label>
              <input
                type="tel"
                dir="ltr"
                inputMode="tel"
                autoComplete="tel"
                maxLength={EMPLOYEE_LIMITS.phone}
                placeholder={t.phonePlaceholder}
                value={phone}
                aria-invalid={fieldErrors.phone ? true : undefined}
                onChange={(e) => setPhone(e.target.value)}
                onBlur={() => {
                  const i = employeeIssues({ isEdit, displayName, username, password, phone, nationalId, address }).phone;
                  setFieldErrors((prev) => ({ ...prev, phone: i && i.code !== "REQUIRED" ? issueText(i) : undefined }));
                }}
                className="w-full px-4 py-2.5 rounded-lg border border-border bg-white text-text-primary focus:outline-none focus:ring-2 focus:ring-accent text-sm"
              />
              {fieldErrors.phone && <p className="mt-1 text-xs text-danger">{fieldErrors.phone}</p>}
            </div>
            <div>
              <label className="block text-sm font-medium text-text-secondary mb-1.5">
                <IdentificationCard className="w-3.5 h-3.5 inline-block me-1" />
                {t.nationalIdLabel}
              </label>
              <input
                type="text"
                dir="ltr"
                inputMode="numeric"
                placeholder={t.nationalIdPlaceholder}
                value={nationalId}
                autoComplete="off"
                onChange={(e) => setNationalId(nationalIdTyping(e.target.value))}
                className="w-full px-4 py-2.5 rounded-lg border border-border bg-white text-text-primary focus:outline-none focus:ring-2 focus:ring-accent text-sm font-mono"
              />
            </div>
          </div>
          <div className="mt-3">
            <label className="block text-sm font-medium text-text-secondary mb-1.5">
              <MapPin className="w-3.5 h-3.5 inline-block me-1" />
              {t.addressLabel}
            </label>
            <textarea
              dir="auto"
              rows={2}
              placeholder={t.addressPlaceholder}
              maxLength={EMPLOYEE_LIMITS.address}
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="w-full px-4 py-2.5 rounded-lg border border-border bg-white text-text-primary focus:outline-none focus:ring-2 focus:ring-accent text-sm resize-none"
            />
          </div>
        </section>

        {/* Section 3: Photos */}
        <section className="pt-4 border-t border-border">
          <h3 className={sectionTitle}>{t.photosSection}</h3>
          <div className="grid grid-cols-2 gap-4">
            <PhotoUploadZone
              label={t.profilePhotoLabel}
              shape="circle"
              path={profilePath}
              previewUrl={profilePending?.previewUrl}
              uploading={profileUploading}
              onPick={(f) => pickPhoto("profile", f)}
              onClear={() => clearPhoto("profile")}
            />
            <PhotoUploadZone
              label={t.idPhotoLabel}
              shape="card"
              path={idPath}
              previewUrl={idPending?.previewUrl}
              uploading={idUploading}
              onPick={(f) => pickPhoto("id", f)}
              onClear={() => clearPhoto("id")}
            />
          </div>
        </section>

        {/* Section 3.5: Branch */}
        {branches.length > 1 && (
          <section className="pt-4 border-t border-border">
            <h3 className={sectionTitle}>
              <Store className="w-3.5 h-3.5 inline-block me-1" />
              {t.branchSection}
            </h3>
            <p className="text-xs text-text-secondary mb-2">
              {t.branchHint}
            </p>
            <select
              value={branchId}
              onChange={(e) => setBranchId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-border bg-white text-sm focus:outline-none focus:border-accent"
            >
              <option value="" disabled>
                {t.branchPlaceholder}
              </option>
              {branches
                .filter((b) => b.isActive)
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                    {b.isPrimary ? t.branchPrimarySuffix : ""}
                  </option>
                ))}
            </select>
          </section>
        )}

        {/* Section 4: Permissions */}
        <section className="pt-4 border-t border-border">
          <h3 className={sectionTitle}>
            <ShieldCheck className="w-3.5 h-3.5 inline-block me-1" />
            {t.permissionsSection}
          </h3>
          <LevelPicker value={perms} onChange={setPerms} disabled={submitting} />
        </section>

        {/* Footer */}
        <div className="flex gap-2 justify-end pt-4 border-t border-border">
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            {t.cancel}
          </Button>
          <Button onClick={submit} loading={submitting || lock.pending}>
            {isEdit ? (
              <>
                <Save className="w-4 h-4 me-1" />
                {t.saveChanges}
              </>
            ) : (
              <>
                <Plus className="w-4 h-4 me-1" />
                {t.addEmployee}
              </>
            )}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
