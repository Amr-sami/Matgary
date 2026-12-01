"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { AppShell } from "@/components/layout/AppShell";
import { Toast } from "@/components/ui/Toast";
import { ToggleSwitch } from "@/components/settings/ToggleSwitch";
import { useDictionary } from "@/components/i18n/DictionaryProvider";
import { ChevronLeft, Clock, Receipt } from "@/lib/icons";
import { can } from "@/lib/permissions";

type EventType =
  | "sale.created"
  // Sale alerts (doc 16 §7): the cha-ching on every shop device. Rendered as
  // its own card above the matrix; only `push` matters (the server forces
  // inApp/email off and delivery instant).
  | "sale.alert"
  | "purchase.received"
  | "inventory.low_stock"
  | "payment.deferred_settled"
  | "leave.requested"
  // Digital collections (doc 15 spec 13 §4.9): the GET lists them only to
  // members who can receive them.
  | "collection.pending"
  | "collection.stale"
  | "collection.unmatched_credit"
  | "collection.source_silent"
  | "collection.limit_warning";

interface Pref {
  eventType: EventType;
  inApp: boolean;
  /** Phone push + (for sale.alert) the dashboard chime. Omitted on PATCH for
   *  the matrix rows, so the server keeps the stored value. */
  push?: boolean;
  email: boolean;
  digestMode: "instant" | "digest";
  isDefault: boolean;
}

interface Payload {
  role: "owner" | "staff";
  preferences: Pref[];
}

export default function NotificationSettingsPage() {
  const dict = useDictionary();
  const t = dict.app.notificationSettings;
  const ts = dict.app.settingsSchedules.links;
  const { data: session } = useSession();
  const principal = session?.user
    ? { role: session.user.role, permissions: session.user.permissions }
    : null;
  // Shift schedules API is owner / manage_team only; report schedule GET is
  // open to every member (PATCH is gated, the sub-page goes read-only).
  const canManageTeam = can(principal, "manage_team");
  const [data, setData] = useState<Payload | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [toast, setToast] = useState<
    { type: "success" | "error"; message: string } | null
  >(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/notifications/preferences", {
        cache: "no-store",
      });
      if (res.ok) setData((await res.json()) as Payload);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const save = useCallback(
    async (patch: Pref) => {
      setSavingKey(patch.eventType);
      // Optimistic update — reflect the change instantly, roll back on failure.
      setData((prev) =>
        prev
          ? {
              ...prev,
              preferences: prev.preferences.map((p) =>
                p.eventType === patch.eventType
                  ? { ...patch, isDefault: false }
                  : p,
              ),
            }
          : prev,
      );
      const res = await fetch("/api/notifications/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventType: patch.eventType,
          inApp: patch.inApp,
          // Only the sale-alert card sends `push`; the matrix has no push
          // column, and omitting it preserves the stored value server-side.
          ...(patch.eventType === "sale.alert" ? { push: patch.push ?? true } : {}),
          email: patch.email,
          digestMode: patch.digestMode,
        }),
      });
      setSavingKey(null);
      if (!res.ok) {
        setToast({ type: "error", message: t.errorToast });
        // Reload to pick up the true state.
        void load();
        return;
      }
      setToast({ type: "success", message: t.savedToast });
      // Re-fetch so isDefault flips accurately (server may have deleted the
      // row if the patch matched the code default).
      void load();
    },
    [load, t.errorToast, t.savedToast],
  );

  if (loading || !data) {
    return (
      <AppShell title={t.title}>
        <p className="text-sm text-text-secondary text-center py-8">…</p>
      </AppShell>
    );
  }

  const events = t.events as Record<
    EventType,
    { title: string; hint: string }
  >;
  const saleAlert = data.preferences.find((p) => p.eventType === "sale.alert") ?? null;
  const matrixRows = data.preferences.filter((p) => p.eventType !== "sale.alert");

  return (
    <AppShell title={t.title}>
      <div className="max-w-3xl mx-auto space-y-5">
        <header>
          <h1 className="text-2xl font-bold">{t.title}</h1>
          <p className="text-sm text-text-secondary mt-0.5">{t.intro}</p>
          <p className="text-xs text-text-secondary mt-2">
            {t.role[data.role]}
          </p>
        </header>

        {/* Schedules — report send times + employee shifts (lateness). */}
        <section className="space-y-2" data-testid="notification-schedules-links">
          <h2 className="text-sm font-semibold text-text-secondary">
            {ts.sectionTitle}
          </h2>
          <ScheduleLink
            href="/settings/notifications/reports"
            icon={<Receipt className="w-5 h-5 text-text-secondary shrink-0 group-hover:text-accent transition-colors" />}
            title={ts.reportsTitle}
            hint={ts.reportsHint}
          />
          {canManageTeam && (
            <ScheduleLink
              href="/settings/notifications/attendance"
              icon={<Clock className="w-5 h-5 text-text-secondary shrink-0 group-hover:text-accent transition-colors" />}
              title={ts.attendanceTitle}
              hint={ts.attendanceHint}
            />
          )}
        </section>

        {saleAlert && (
          <section
            data-testid="sale-alerts-card"
            className="rounded-2xl border border-border bg-white px-4 py-4"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="text-sm font-medium flex items-center gap-2">
                  {events["sale.alert"]?.title ?? "sale.alert"}
                  {saleAlert.isDefault && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-bg-main text-text-secondary">
                      {t.defaultBadge}
                    </span>
                  )}
                </div>
                <p className="text-xs text-text-secondary mt-0.5">
                  {events["sale.alert"]?.hint}
                </p>
                <p className="text-xs text-text-secondary mt-2">
                  {dict.app.saleAlerts.webHint}
                </p>
              </div>
              <ToggleSwitch
                testId="sale-alerts-switch"
                label={dict.app.saleAlerts.switch}
                value={saleAlert.push ?? true}
                disabled={savingKey === "sale.alert"}
                onChange={(v) =>
                  save({
                    ...saleAlert,
                    inApp: false,
                    push: v,
                    email: false,
                    digestMode: "instant",
                  })
                }
              />
            </div>
          </section>
        )}

        <section className="rounded-2xl border border-border bg-white overflow-hidden">
          <div className="grid grid-cols-[1fr_auto_auto_auto] gap-3 items-center px-4 py-2 border-b border-border bg-bg-main/40 text-xs font-semibold text-text-secondary">
            <div>{t.headers.event}</div>
            <div className="text-center min-w-14">{t.headers.inApp}</div>
            <div className="text-center min-w-14">{t.headers.email}</div>
            <div className="text-center min-w-24">{t.headers.delivery}</div>
          </div>
          {matrixRows.map((p) => {
            const meta = events[p.eventType];
            return (
              <div
                key={p.eventType}
                className="grid grid-cols-[1fr_auto_auto_auto] gap-3 items-center px-4 py-3 border-b border-border last:border-b-0"
              >
                <div>
                  <div className="text-sm font-medium flex items-center gap-2">
                    {meta?.title ?? p.eventType}
                    {p.isDefault && (
                      <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-bg-main text-text-secondary">
                        {t.defaultBadge}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-text-secondary mt-0.5">
                    {meta?.hint}
                  </p>
                </div>
                <div className="text-center">
                  <ToggleSwitch
                    value={p.inApp}
                    disabled={savingKey === p.eventType}
                    onChange={(v) => save({ ...p, inApp: v })}
                  />
                </div>
                <div className="text-center">
                  <ToggleSwitch
                    value={p.email}
                    disabled={savingKey === p.eventType}
                    onChange={(v) => save({ ...p, email: v })}
                  />
                </div>
                <div className="text-center">
                  <select
                    disabled={!p.email || savingKey === p.eventType}
                    value={p.digestMode}
                    onChange={(e) =>
                      save({
                        ...p,
                        digestMode: e.target.value as "instant" | "digest",
                      })
                    }
                    className="text-xs px-2 py-1 rounded-md border border-border bg-white disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <option value="instant">{t.delivery.instant}</option>
                    <option value="digest">{t.delivery.digest}</option>
                  </select>
                </div>
              </div>
            );
          })}
        </section>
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


function ScheduleLink({
  href,
  icon,
  title,
  hint,
}: {
  href: string;
  icon: React.ReactNode;
  title: string;
  hint: string;
}) {
  return (
    <Link
      href={href}
      className="group block bg-white rounded-xl border border-border p-4 hover:border-accent transition-colors"
    >
      <div className="flex items-center gap-3">
        {icon}
        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-bold text-text-primary">{title}</h3>
          <p className="text-xs text-text-secondary mt-0.5">{hint}</p>
        </div>
        <ChevronLeft className="w-5 h-5 text-text-secondary shrink-0 ltr:rotate-180 group-hover:text-accent transition-colors" />
      </div>
    </Link>
  );
}
