// /settings/notifications/reports — when the scheduled reports go out.
//
// Mirrors apps/mobile/src/app/(app)/settings/notifications/reports.tsx.
// Reads/writes tenant_report_settings via /api/settings/notifications/reports;
// the reports-tick cron reads the same row every 15 min. GET is open to every
// member; PATCH needs owner / manage_digest_settings (SEC-28), so the controls go read-only
// otherwise.

"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { AppShell } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { Toast } from "@/components/ui/Toast";
import { ToggleSwitch } from "@/components/settings/ToggleSwitch";
import { useDictionary } from "@/components/i18n/DictionaryProvider";
import { ChevronRight } from "@/lib/icons";
import { can } from "@/lib/permissions";

interface ReportSettings {
  dailyEnabled: boolean;
  dailyHour: number;
  weeklyEnabled: boolean;
  weeklyDow: number;
  weeklyHour: number;
  monthlyEnabled: boolean;
  monthlyDay: number;
  monthlyHour: number;
}

type Patch = Partial<ReportSettings>;

const DOW_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const HOURS = Array.from({ length: 24 }, (_, i) => i);
const MONTH_DAYS = Array.from({ length: 28 }, (_, i) => i + 1);
const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;

export default function ReportScheduleSettingsPage() {
  const dict = useDictionary();
  const t = dict.app.settingsSchedules.reports;
  const tc = dict.app.settingsSchedules.common;
  const { data: session } = useSession();
  const principal = session?.user
    ? { role: session.user.role, permissions: session.user.permissions }
    : null;
  const canEdit = can(principal, "manage_digest_settings");

  const [settings, setSettings] = useState<ReportSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<
    { type: "success" | "error"; message: string } | null
  >(null);

  const load = useCallback(async () => {
    setLoadFailed(false);
    try {
      const res = await fetch("/api/settings/notifications/reports", {
        cache: "no-store",
      });
      if (!res.ok) throw new Error(String(res.status));
      setSettings((await res.json()) as ReportSettings);
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = useCallback(
    async (patch: Patch) => {
      if (!settings || !canEdit) return;
      const prev = settings;
      // Optimistic — roll back on failure.
      setSettings({ ...settings, ...patch });
      setSaving(true);
      try {
        const res = await fetch("/api/settings/notifications/reports", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        });
        if (!res.ok) throw new Error(String(res.status));
        setToast({ type: "success", message: tc.saved });
      } catch {
        setSettings(prev);
        setToast({ type: "error", message: tc.saveFailed });
      } finally {
        setSaving(false);
      }
    },
    [settings, canEdit, tc.saved, tc.saveFailed],
  );

  const hourOptions = HOURS.map((h) => ({ value: String(h), label: hh(h) }));
  const dowOptions = DOW_KEYS.map((k, i) => ({
    value: String(i),
    label: tc.days[k],
  }));
  const dayOptions = MONTH_DAYS.map((d) => ({
    value: String(d),
    label: String(d),
  }));
  const locked = !canEdit || saving;

  let body: React.ReactNode;
  if (loading) {
    body = (
      <div className="space-y-4">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-36 w-full rounded-2xl" />
        ))}
      </div>
    );
  } else if (loadFailed || !settings) {
    body = (
      <div className="rounded-2xl border border-border bg-white p-6 text-center space-y-3">
        <p className="text-sm text-text-secondary">{tc.loadFailed}</p>
        <Button variant="secondary" size="sm" onClick={() => void load()}>
          {tc.retry}
        </Button>
      </div>
    );
  } else {
    const s = settings;
    body = (
      <div className="space-y-4">
        {!canEdit && (
          <p
            data-testid="report-schedule-read-only"
            className="rounded-xl border border-border bg-white px-4 py-3 text-xs text-text-secondary"
          >
            {t.readOnly}
          </p>
        )}

        <ScheduleCard
          testId="report-schedule-daily"
          title={t.daily.label}
          hint={t.daily.hint}
          enabledLabel={t.fields.enabled}
          enabled={s.dailyEnabled}
          disabled={locked}
          onToggle={(v) => save({ dailyEnabled: v })}
        >
          <Select
            label={t.fields.time}
            options={hourOptions}
            value={String(s.dailyHour)}
            disabled={locked || !s.dailyEnabled}
            onChange={(e) => save({ dailyHour: Number(e.target.value) })}
          />
        </ScheduleCard>

        <ScheduleCard
          testId="report-schedule-weekly"
          title={t.weekly.label}
          hint={t.weekly.hint}
          enabledLabel={t.fields.enabled}
          enabled={s.weeklyEnabled}
          disabled={locked}
          onToggle={(v) => save({ weeklyEnabled: v })}
        >
          <Select
            label={t.fields.day}
            options={dowOptions}
            value={String(s.weeklyDow)}
            disabled={locked || !s.weeklyEnabled}
            onChange={(e) => save({ weeklyDow: Number(e.target.value) })}
          />
          <Select
            label={t.fields.time}
            options={hourOptions}
            value={String(s.weeklyHour)}
            disabled={locked || !s.weeklyEnabled}
            onChange={(e) => save({ weeklyHour: Number(e.target.value) })}
          />
        </ScheduleCard>

        <ScheduleCard
          testId="report-schedule-monthly"
          title={t.monthly.label}
          hint={t.monthly.hint}
          enabledLabel={t.fields.enabled}
          enabled={s.monthlyEnabled}
          disabled={locked}
          onToggle={(v) => save({ monthlyEnabled: v })}
        >
          <Select
            label={t.fields.dayOfMonth}
            options={dayOptions}
            value={String(s.monthlyDay)}
            disabled={locked || !s.monthlyEnabled}
            onChange={(e) => save({ monthlyDay: Number(e.target.value) })}
          />
          <Select
            label={t.fields.time}
            options={hourOptions}
            value={String(s.monthlyHour)}
            disabled={locked || !s.monthlyEnabled}
            onChange={(e) => save({ monthlyHour: Number(e.target.value) })}
          />
        </ScheduleCard>
      </div>
    );
  }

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
          <p className="text-sm text-text-secondary">{t.intro}</p>
        </header>
        {body}
      </div>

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

function ScheduleCard({
  testId,
  title,
  hint,
  enabledLabel,
  enabled,
  disabled,
  onToggle,
  children,
}: {
  testId: string;
  title: string;
  hint: string;
  enabledLabel: string;
  enabled: boolean;
  disabled: boolean;
  onToggle: (v: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <section
      data-testid={testId}
      className="rounded-2xl border border-border bg-white p-5 space-y-4"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold">{title}</h2>
          <p className="text-xs text-text-secondary mt-1">{hint}</p>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-text-secondary">{enabledLabel}</span>
          <ToggleSwitch
            value={enabled}
            disabled={disabled}
            label={`${title} — ${enabledLabel}`}
            onChange={onToggle}
          />
        </div>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">{children}</div>
    </section>
  );
}
