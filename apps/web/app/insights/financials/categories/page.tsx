// /insights/financials/categories — expense category manager.
//
// Mirrors apps/mobile/src/app/(app)/financials/categories.tsx. The tree is
// two levels deep: groups (roots) → subcategories. System rows are read-only
// and badge-labelled; tenant-custom subcategories can be created under any
// group, renamed, or archived. Archive is refused server-side (409
// CATEGORY_IN_USE) while posted expenses still point at the category.
// Mutations need `manage_expense_categories`; viewing needs view_financials.

"use client";

import { useMemo, useRef, useState } from "react";
import { apiErrorMessage } from "@/lib/forms/api-error";
import { useSession } from "next-auth/react";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { Select } from "@/components/ui/Select";
import { Toast } from "@/components/ui/Toast";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import {
  useFinanceCategories,
  type FinanceCategoryNode,
} from "@/hooks/useFinancials";
import { Pencil, Plus, Tag, Trash2 } from "@/lib/icons";
import { can } from "@/lib/permissions";

type ToastState = { type: "success" | "error"; message: string } | null;

export default function FinancialsCategoriesPage() {
  const dict = useDictionary();
  const locale = useLocale();
  const t = dict.app.settingsSchedules.categories;
  const tc = dict.app.settingsSchedules.common;
  const { data: session } = useSession();
  const principal = session?.user
    ? { role: session.user.role, permissions: session.user.permissions }
    : null;
  const canManage = can(principal, "manage_expense_categories");

  const { tree, loading, error, forbidden, refresh } = useFinanceCategories();

  const [createOpen, setCreateOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<FinanceCategoryNode | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<FinanceCategoryNode | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [toast, setToast] = useState<ToastState>(null);

  const nameOf = (c: FinanceCategoryNode) =>
    locale === "ar" ? c.nameAr || c.nameEn : c.nameEn || c.nameAr;

  const groups = useMemo(
    () => (tree ?? []).filter((g) => !g.archivedAt),
    [tree],
  );

  async function archive() {
    if (!archiveTarget) return;
    setArchiving(true);
    try {
      const res = await fetch(`/api/financials/categories/${archiveTarget.id}`, {
        method: "DELETE",
      });
      if (res.status === 409) {
        const j = (await res.json().catch(() => ({}))) as { expenseCount?: number };
        setToast({
          type: "error",
          message: t.errors.inUse.replace("{n}", String(j.expenseCount ?? "")),
        });
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      setToast({ type: "success", message: t.archived });
      await refresh();
    } catch {
      setToast({ type: "error", message: t.errors.generic });
    } finally {
      setArchiving(false);
    }
  }

  if (loading) return <PageSkeleton variant="list" />;

  if (forbidden) {
    return (
      <p className="rounded-2xl border border-border bg-white p-6 text-sm text-text-secondary">
        {t.noPermission}
      </p>
    );
  }

  if (error || !tree) {
    return (
      <div className="rounded-2xl border border-border bg-white p-6 text-center space-y-3">
        <p className="text-sm text-text-secondary">{tc.loadFailed}</p>
        <Button variant="secondary" size="sm" onClick={() => void refresh()}>
          {tc.retry}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-4" data-testid="financials-categories">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-lg font-bold text-text-primary">{t.title}</h3>
          <p className="text-sm text-text-secondary max-w-2xl">{t.intro}</p>
          {!canManage && (
            <p className="text-xs text-text-secondary">{t.noPermission}</p>
          )}
        </div>
        {canManage && (
          <Button
            size="sm"
            data-testid="category-create-open"
            onClick={() => setCreateOpen(true)}
          >
            <Plus className="w-4 h-4" />
            {t.add}
          </Button>
        )}
      </div>

      {groups.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-12 text-center rounded-2xl border border-border bg-white">
          <Tag className="w-9 h-9 mb-4 text-text-secondary" />
          <p className="text-text-secondary max-w-sm">{t.empty}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {groups.map((group) => (
            <section
              key={group.id}
              className="rounded-2xl border border-border bg-white overflow-hidden"
            >
              <header className="flex items-center justify-between gap-2 px-4 py-3 border-b border-border bg-bg-main/40">
                <h4 className="text-sm font-semibold text-text-primary">
                  {nameOf(group)}
                </h4>
                {group.isSystem && <Pill>{t.systemBadge}</Pill>}
              </header>
              {group.children.length === 0 ? (
                <p className="px-4 py-3 text-sm text-text-secondary">{t.noChildren}</p>
              ) : (
                <ul>
                  {group.children.map((c) => (
                    <li
                      key={c.id}
                      className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-border last:border-b-0"
                    >
                      <span className="text-sm text-text-primary truncate">
                        {nameOf(c)}
                      </span>
                      {c.archivedAt ? (
                        <Pill>{t.archivedBadge}</Pill>
                      ) : c.isSystem ? (
                        <Pill>{t.systemBadge}</Pill>
                      ) : canManage ? (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => setRenameTarget(c)}
                            aria-label={`${t.rename} — ${nameOf(c)}`}
                            title={t.rename}
                            className="p-2 rounded-lg text-text-secondary hover:text-accent hover:bg-bg-main transition-colors"
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setArchiveTarget(c)}
                            aria-label={`${t.archive} — ${nameOf(c)}`}
                            title={t.archive}
                            className="p-2 rounded-lg text-text-secondary hover:text-danger hover:bg-bg-main transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>
      )}

      {canManage && (
        <CreateCategoryModal
          isOpen={createOpen}
          onClose={() => setCreateOpen(false)}
          groups={groups}
          nameOf={nameOf}
          onDone={async (msg, ok) => {
            setToast({ type: ok ? "success" : "error", message: msg });
            if (ok) {
              setCreateOpen(false);
              await refresh();
            }
          }}
        />
      )}

      {canManage && renameTarget && (
        <RenameCategoryModal
          key={renameTarget.id}
          target={renameTarget}
          onClose={() => setRenameTarget(null)}
          onDone={async (msg, ok) => {
            setToast({ type: ok ? "success" : "error", message: msg });
            if (ok) {
              setRenameTarget(null);
              await refresh();
            }
          }}
        />
      )}

      <ConfirmDialog
        isOpen={archiveTarget !== null}
        onClose={() => setArchiveTarget(null)}
        onConfirm={archive}
        title={t.archiveConfirmTitle}
        message={t.archiveConfirmMessage.replace(
          "{name}",
          archiveTarget ? nameOf(archiveTarget) : "",
        )}
        confirmText={t.archive}
        cancelText={tc.cancel}
        loading={archiving}
      />

      {toast && (
        <Toast
          type={toast.type}
          message={toast.message}
          onClose={() => setToast(null)}
        />
      )}
    </div>
  );
}

function Pill({ children }: { children: React.ReactNode }) {
  return (
    <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-bg-main text-text-secondary shrink-0">
      {children}
    </span>
  );
}

function errorMessage(
  t: { errors: { slugConflict: string; parentInvalid: string; generic: string } },
  body: unknown,
): string {
  // VALIDATION_ERROR / INVALID_JSON → the server's localised message.
  return apiErrorMessage(body, t.errors.generic, (code) =>
    code === "SLUG_CONFLICT" ? t.errors.slugConflict : code === "PARENT_INVALID" ? t.errors.parentInvalid : undefined,
  );
}

function CreateCategoryModal({
  isOpen,
  onClose,
  groups,
  nameOf,
  onDone,
}: {
  isOpen: boolean;
  onClose: () => void;
  groups: FinanceCategoryNode[];
  nameOf: (c: FinanceCategoryNode) => string;
  onDone: (message: string, ok: boolean) => Promise<void> | void;
}) {
  const dict = useDictionary();
  const t = dict.app.settingsSchedules.categories;
  const tc = dict.app.settingsSchedules.common;
  const [parentId, setParentId] = useState("");
  const [nameAr, setNameAr] = useState("");
  const [nameEn, setNameEn] = useState("");
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);

  const canSave =
    !!parentId && nameAr.trim().length > 0 && nameEn.trim().length > 0 && !saving;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    // The ref closes the double-submit gap before `saving` re-renders.
    if (!canSave || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    try {
      const res = await fetch("/api/financials/categories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          parentId,
          nameAr: nameAr.trim(),
          nameEn: nameEn.trim(),
        }),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        await onDone(errorMessage(t, j), false);
        return;
      }
      setParentId("");
      setNameAr("");
      setNameEn("");
      await onDone(t.created, true);
    } catch {
      await onDone(t.errors.generic, false);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t.newTitle}>
      <form onSubmit={submit} className="space-y-4" data-testid="category-create">
        <Select
          label={t.pickGroup}
          placeholder={t.pickGroupPlaceholder}
          options={groups.map((g) => ({ value: g.id, label: nameOf(g) }))}
          value={parentId}
          onChange={(e) => setParentId(e.target.value)}
          required
        />
        <Input
          label={t.fieldNameAr}
          value={nameAr}
          onChange={(e) => setNameAr(e.target.value)}
          maxLength={80}
          dir="rtl"
          required
        />
        <div>
          <Input
            label={t.fieldNameEn}
            value={nameEn}
            onChange={(e) => setNameEn(e.target.value)}
            maxLength={80}
            dir="ltr"
            required
          />
          <p className="mt-1 text-xs text-text-secondary">{t.fieldNameEnHint}</p>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            {tc.cancel}
          </Button>
          <Button type="submit" loading={saving} disabled={!canSave}>
            {tc.save}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function RenameCategoryModal({
  target,
  onClose,
  onDone,
}: {
  target: FinanceCategoryNode;
  onClose: () => void;
  onDone: (message: string, ok: boolean) => Promise<void> | void;
}) {
  const dict = useDictionary();
  const t = dict.app.settingsSchedules.categories;
  const tc = dict.app.settingsSchedules.common;
  const [nameAr, setNameAr] = useState(target.nameAr);
  const [nameEn, setNameEn] = useState(target.nameEn);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);

  const changed =
    nameAr.trim() !== target.nameAr || nameEn.trim() !== target.nameEn;
  const canSave =
    changed && nameAr.trim().length > 0 && nameEn.trim().length > 0 && !saving;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    // The ref closes the double-submit gap before `saving` re-renders.
    if (!canSave || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    try {
      const res = await fetch(`/api/financials/categories/${target.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nameAr: nameAr.trim(), nameEn: nameEn.trim() }),
      });
      if (!res.ok) {
        const j = (await res.json().catch(() => ({}))) as { error?: string };
        await onDone(errorMessage(t, j), false);
        return;
      }
      await onDone(t.renamed, true);
    } catch {
      await onDone(t.errors.generic, false);
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <Modal isOpen onClose={onClose} title={t.renameTitle}>
      <form onSubmit={submit} className="space-y-4" data-testid="category-rename">
        <Input
          label={t.fieldNameAr}
          value={nameAr}
          onChange={(e) => setNameAr(e.target.value)}
          maxLength={80}
          dir="rtl"
          required
        />
        <Input
          label={t.fieldNameEn}
          value={nameEn}
          onChange={(e) => setNameEn(e.target.value)}
          maxLength={80}
          dir="ltr"
          required
        />
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={saving}>
            {tc.cancel}
          </Button>
          <Button type="submit" loading={saving} disabled={!canSave}>
            {tc.save}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
