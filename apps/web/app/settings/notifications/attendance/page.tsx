// /settings/notifications/attendance — employee shift schedules that drive
// the late-arrival alert.
//
// Mirrors apps/mobile/src/app/(app)/settings/notifications/attendance.tsx.
// Reads/writes /api/attendance/schedules (+ /[userId] for removal); the
// attendance-late-sweep cron reads the same rows every 5 min. Owner /
// manage_team only (same gate as the API). graceMinutes -1 = store default.

"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { AppShell } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { Toast } from "@/components/ui/Toast";
import { ToggleSwitch } from "@/components/settings/ToggleSwitch";
import { useDictionary } from "@/components/i18n/DictionaryProvider";
import { ChevronRight, Clock, Pencil, Plus } from "@/lib/icons";
import { can } from "@/lib/permissions";
import { cn } from "@/lib/utils";

interface Schedule {
  id: string;
  userId: string;
  userName: string | null;
  shiftStart: string;
  shiftEnd: string;
  workDays: number;
  graceMinutes: number;
  enabled: boolean;
}

interface TeamMember {
  userId: string;
  loginEmail: string;
  username: string;
  displayName: string;
  role: string;
}

interface Draft {
  userId: string;
  userName: string | null;
  shiftStart: string;
  shiftEnd: string;
  workDays: number;
  graceMinutes: number;
  enabled: boolean;
  isNew: boolean;
}

const DOW_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const WORKDAY_BITS = DOW_KEYS.map((_, idx) => 1 << idx);
const HOURS = Array.from({ length: 24 }, (_, i) => i);
const MINUTES = [0, 15, 30, 45] as const;
const GRACE_OPTIONS = [-1, 0, 5, 10, 15, 30, 60] as const;
const EGYPT_DEFAULT_WORKDAYS = 95; // Sun..Thu + Sat (Fri off) — same as mobile
const DEFAULT_SHIFT_START = "09:00:00";
const DEFAULT_SHIFT_END = "17:00:00";

const pad = (n: number) => String(n).padStart(2, "0");

function parseHHMM(s: string): { h: number; m: number } {
  const [h, m] = s.split(":").map((p) => Number(p));
  return { h: h ?? 0, m: m ?? 0 };
}

function formatTime(s: string): string {
  const { h, m } = parseHHMM(s);
  return `${pad(h)}:${pad(m)}`;
}

function buildTime(h: number, m: number): string {
  return `${pad(h)}:${pad(m)}:00`;
}

export default function AttendanceScheduleSettingsPage() {
  const dict = useDictionary();
  const t = dict.app.settingsSchedules.attendance;
  const tc = dict.app.settingsSchedules.common;
  const { data: session, status } = useSession();
  const principal = session?.user
    ? { role: session.user.role, permissions: session.user.permissions }
    : null;
  const canManage = can(principal, "manage_team");

  const [schedules, setSchedules] = useState<Schedule[] | null>(null);
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [toast, setToast] = useState<
    { type: "success" | "error"; message: string } | null
  >(null);

  const load = useCallback(async () => {
    setLoadFailed(false);
    try {
      const [sRes, tRes] = await Promise.all([
        fetch("/api/attendance/schedules", { cache: "no-store" }),
        fetch("/api/team", { cache: "no-store" }),
      ]);
      if (!sRes.ok) throw new Error(String(sRes.status));
      const sj = (await sRes.json()) as { schedules: Schedule[] };
      setSchedules(sj.schedules);
      if (tRes.ok) {
        const tj = (await tRes.json()) as { data: TeamMember[] };
        setMembers(tj.data ?? []);
      }
    } catch {
      setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    if (canManage) void load();
  }, [canManage, load]);

  const addable = useMemo(() => {
    const taken = new Set((schedules ?? []).map((s) => s.userId));
    return members.filter((m) => !taken.has(m.userId) && m.role !== "owner");
  }, [members, schedules]);

  const workDaysLabel = (mask: number) => {
    const picked = DOW_KEYS.filter((_, i) => (mask & WORKDAY_BITS[i]!) !== 0);
    if (picked.length === 0) return t.inherits;
    return picked.map((k) => tc.days[k]).join(" · ");
  };
  const graceLabel = (g: number) =>
    g < 0 ? t.graceInherit : t.graceValue.replace("{n}", String(g));

  function openNew(m: TeamMember) {
    setPickerOpen(false);
    setDraft({
      userId: m.userId,
      userName: m.displayName || m.username || null,
      shiftStart: DEFAULT_SHIFT_START,
      shiftEnd: DEFAULT_SHIFT_END,
      workDays: EGYPT_DEFAULT_WORKDAYS,
      graceMinutes: -1,
      enabled: true,
      isNew: true,
    });
  }

  function openEdit(s: Schedule) {
    setDraft({
      userId: s.userId,
      userName: s.userName,
      shiftStart: s.shiftStart,
      shiftEnd: s.shiftEnd,
      workDays: s.workDays,
      graceMinutes: s.graceMinutes,
      enabled: s.enabled,
      isNew: false,
    });
  }

  async function save() {
    if (!draft) return;
    setSaving(true);
    try {
      const res = await fetch("/api/attendance/schedules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: draft.userId,
          shiftStart: draft.shiftStart,
          shiftEnd: draft.shiftEnd,
          workDays: draft.workDays,
          graceMinutes: draft.graceMinutes,
          enabled: draft.enabled,
        }),
      });
      if (!res.ok) throw new Error(String(res.status));
      setDraft(null);
      setToast({ type: "success", message: tc.saved });
      await load();
    } catch {
      setToast({ type: "error", message: tc.saveFailed });
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!draft || draft.isNew) return;
    setSaving(true);
    try {
      const res = await fetch(
        `/api/attendance/schedules/${encodeURIComponent(draft.userId)}`,
        { method: "DELETE" },
      );
      if (!res.ok) throw new Error(String(res.status));
      setDraft(null);
      setToast({ type: "success", message: t.removed });
      await load();
    } catch {
      setToast({ type: "error", message: tc.saveFailed });
    } finally {
      setSaving(false);
    }
  }

  let body: React.ReactNode;
  if (status === "loading") {
    body = <Skeleton className="h-40 w-full rounded-2xl" />;
  } else if (!canManage) {
    body = (
      <p
        data-testid="attendance-schedules-no-permission"
        className="rounded-2xl border border-border bg-white p-6 text-sm text-text-secondary"
      >
        {tc.noPermission}
      </p>
    );
  } else if (loadFailed) {
    body = (
      <div className="rounded-2xl border border-border bg-white p-6 text-center space-y-3">
        <p className="text-sm text-text-secondary">{tc.loadFailed}</p>
        <Button variant="secondary" size="sm" onClick={() => void load()}>
          {tc.retry}
        </Button>
      </div>
    );
  } else {
    body = (
      <div className="space-y-4">
        <section className="rounded-2xl border border-border bg-white p-5">
          <h2 className="text-base font-semibold">{t.policyTitle}</h2>
          <p className="text-xs text-text-secondary mt-1 leading-relaxed">
            {t.policyHint}
          </p>
        </section>

        <div className="flex items-center justify-between gap-3">
          <h2 className="text-base font-semibold">{t.schedulesTitle}</h2>
          <Button
            size="sm"
            variant="secondary"
            data-testid="attendance-add-schedule"
            disabled={schedules === null || addable.length === 0}
            onClick={() => setPickerOpen(true)}
          >
            <Plus className="w-4 h-4" />
            {t.add}
          </Button>
        </div>

        {schedules === null ? (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-20 w-full rounded-xl" />
            ))}
          </div>
        ) : schedules.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center rounded-2xl border border-border bg-white">
            <Clock className="w-9 h-9 mb-4 text-text-secondary" />
            <p className="text-text-secondary max-w-sm text-sm">{t.empty}</p>
          </div>
        ) : (
          <ul className="rounded-2xl border border-border bg-white overflow-hidden">
            {schedules.map((s) => (
              <li
                key={s.id}
                className="border-b border-border last:border-b-0"
              >
                <button
                  type="button"
                  onClick={() => openEdit(s)}
                  aria-label={`${t.edit} — ${s.userName ?? ""}`}
                  className="w-full flex items-center gap-3 px-4 py-3 text-start hover:bg-bg-main/40 transition-colors"
                >
                  <div className="flex-1 min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold truncate">
                        {s.userName ?? "—"}
                      </span>
                      {!s.enabled && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-bg-main text-text-secondary">
                          {t.disabledBadge}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-text-secondary tabular-nums" dir="ltr" style={{ textAlign: "start" }}>
                      {formatTime(s.shiftStart)} – {formatTime(s.shiftEnd)}
                    </p>
                    <p className="text-xs text-text-secondary truncate">
                      {workDaysLabel(s.workDays)}
                    </p>
                    <p className="text-xs text-text-secondary">
                      {t.graceMinutes}: {graceLabel(s.graceMinutes)}
                    </p>
                  </div>
                  <Pencil className="w-4 h-4 text-text-secondary shrink-0" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  const start = draft ? parseHHMM(draft.shiftStart) : { h: 0, m: 0 };
  const end = draft ? parseHHMM(draft.shiftEnd) : { h: 0, m: 0 };
  const hourOptions = HOURS.map((h) => ({ value: String(h), label: `${pad(h)}` }));
  const minuteOptions = MINUTES.map((m) => ({ value: String(m), label: pad(m) }));
  // Keep a non-standard minute (set elsewhere) selectable.
  const minuteOpts = (m: number) =>
    (MINUTES as readonly number[]).includes(m)
      ? minuteOptions
      : [...minuteOptions, { value: String(m), label: pad(m) }];

  return (
    <AppShell title={t.title}>
      <div className="max-w-2xl mx-auto space-y-5">
        <header className="space-y-2">
          <Link
            href="/settings/notifications"
            className="inline-flex items-center gap-1 text-sm text-text-secondary hover:text-accent transition-colors"
          >
            <ChevronRight className="w-4 h-4 rtl:rotate-0 ltr:rotate-180" />
            {tc.back}
          </Link>
          <h1 className="text-2xl font-bold">{t.title}</h1>
        </header>
        {body}
      </div>

      {/* Member picker */}
      <Modal
        isOpen={pickerOpen}
        onClose={() => setPickerOpen(false)}
        title={t.pickMember}
      >
        {addable.length === 0 ? (
          <p className="text-sm text-text-secondary">{t.noMembers}</p>
        ) : (
          <ul className="space-y-2">
            {addable.map((m) => (
              <li key={m.userId}>
                <button
                  type="button"
                  onClick={() => openNew(m)}
                  className="w-full text-start rounded-xl border border-border px-4 py-3 hover:border-accent transition-colors"
                >
                  <div className="text-sm font-semibold">
                    {m.displayName || m.username}
                  </div>
                  <div className="text-xs text-text-secondary" dir="ltr" style={{ textAlign: "start" }}>
                    {m.loginEmail}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Modal>

      {/* Schedule editor */}
      <Modal
        isOpen={draft !== null}
        onClose={() => (saving ? undefined : setDraft(null))}
        title={draft?.userName ?? t.editorTitle}
      >
        {draft && (
          <div className="space-y-5" data-testid="attendance-schedule-editor">
            <p className="text-xs text-text-secondary">{t.editorSubtitle}</p>

            <div className="flex items-center justify-between gap-3">
              <span className="text-sm font-medium">{t.enabled}</span>
              <ToggleSwitch
                value={draft.enabled}
                label={t.enabled}
                onChange={(v) => setDraft({ ...draft, enabled: v })}
              />
            </div>

            <TimeField
              label={t.shiftStart}
              hourLabel={t.hour}
              minuteLabel={t.minute}
              h={start.h}
              m={start.m}
              hourOptions={hourOptions}
              minuteOptions={minuteOpts(start.m)}
              onChange={(h, m) => setDraft({ ...draft, shiftStart: buildTime(h, m) })}
            />
            <TimeField
              label={t.shiftEnd}
              hourLabel={t.hour}
              minuteLabel={t.minute}
              h={end.h}
              m={end.m}
              hourOptions={hourOptions}
              minuteOptions={minuteOpts(end.m)}
              onChange={(h, m) => setDraft({ ...draft, shiftEnd: buildTime(h, m) })}
            />

            <fieldset>
              <legend className="block text-sm font-medium text-text-secondary mb-1.5">
                {t.workDays}
              </legend>
              <div className="flex flex-wrap gap-2">
                {DOW_KEYS.map((k, i) => {
                  const bit = WORKDAY_BITS[i]!;
                  const active = (draft.workDays & bit) !== 0;
                  return (
                    <button
                      key={k}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        setDraft({
                          ...draft,
                          workDays: active ? draft.workDays & ~bit : draft.workDays | bit,
                        })
                      }
                      className={cn(
                        "px-3 py-1.5 rounded-lg border text-sm font-medium transition-colors",
                        active
                          ? "bg-accent text-white border-accent"
                          : "bg-white text-text-secondary border-border hover:bg-bg-main",
                      )}
                    >
                      {tc.days[k]}
                    </button>
                  );
                })}
              </div>
            </fieldset>

            <Select
              label={t.graceMinutes}
              options={GRACE_OPTIONS.map((g) => ({
                value: String(g),
                label: graceLabel(g),
              }))}
              value={String(draft.graceMinutes)}
              onChange={(e) =>
                setDraft({ ...draft, graceMinutes: Number(e.target.value) })
              }
            />

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-border">
              {!draft.isNew ? (
                <Button
                  variant="ghost"
                  className="text-danger"
                  disabled={saving}
                  onClick={() => setConfirmRemove(true)}
                >
                  {t.remove}
                </Button>
              ) : (
                <span />
              )}
              <div className="flex gap-2">
                <Button variant="ghost" disabled={saving} onClick={() => setDraft(null)}>
                  {tc.cancel}
                </Button>
                <Button loading={saving} onClick={() => void save()}>
                  {tc.save}
                </Button>
              </div>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        isOpen={confirmRemove}
        onClose={() => setConfirmRemove(false)}
        onConfirm={remove}
        title={t.removeConfirmTitle}
        message={t.removeConfirmMessage.replace("{name}", draft?.userName ?? "—")}
        confirmText={t.remove}
        cancelText={tc.cancel}
        loading={saving}
      />

      {toast && (
        <Toast
          type={toast.type}
          message={toast.message}
          onClose={() => setToast(null)}
        />
      )}
    </AppShell>
  );
}

function TimeField({
  label,
  hourLabel,
  minuteLabel,
  h,
  m,
  hourOptions,
  minuteOptions,
  onChange,
}: {
  label: string;
  hourLabel: string;
  minuteLabel: string;
  h: number;
  m: number;
  hourOptions: { value: string; label: string }[];
  minuteOptions: { value: string; label: string }[];
  onChange: (h: number, m: number) => void;
}) {
  return (
    <fieldset>
      <legend className="block text-sm font-medium text-text-secondary mb-1.5">
        {label}
      </legend>
      {/* Hour then minute, always laid out LTR so "09 : 30" reads naturally. */}
      <div className="grid grid-cols-2 gap-3" dir="ltr">
        <Select
          aria-label={`${label} — ${hourLabel}`}
          options={hourOptions}
          value={String(h)}
          onChange={(e) => onChange(Number(e.target.value), m)}
        />
        <Select
          aria-label={`${label} — ${minuteLabel}`}
          options={minuteOptions}
          value={String(m)}
          onChange={(e) => onChange(h, Number(e.target.value))}
        />
      </div>
    </fieldset>
  );
}
