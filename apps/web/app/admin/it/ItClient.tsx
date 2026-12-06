"use client";

import { apiErrorMessage } from "@/lib/forms/api-error";
import { isDateOnly } from "@/lib/forms/dates";
import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  Bell,
  CalendarCheck,
  CheckCircle,
  Clock,
  DollarSign,
  Download,
  Gauge,
  Globe,
  LayoutDashboard,
  Phone,
  Send,
  Sparkle,
  Store,
  TrendingUp,
  User as UserIcon,
  Users,
  Wallet,
  type LucideIcon,
} from "@/lib/icons";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { ItShell, type ItNavItem } from "@/components/admin/ItShell";
import { StatCard } from "@/components/dashboard/StatCard";
import { Button } from "@/components/ui/Button";
import type { ItOverview, ProbeSummary } from "@/lib/admin/it-overview";
import type { InstallRow, PaymentsSummary } from "@/lib/admin/it-business";

type Renewal = ItOverview["renewals"][number];

const REFRESH_MS = 60_000;
const fmtNum = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 0 });
const fmtBytes = (b: number | null) => {
  if (b === null) return "—";
  const gb = b / 1024 ** 3;
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(b / 1024 ** 2)} MB`;
};
const fmtDuration = (sec: number) => {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
};
const daysUntil = (iso: string | null) =>
  iso ? Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000) : null;

const VIEWS = ["overview", "errors", "users", "payments", "delivery", "renewals", "server"] as const;
type View = (typeof VIEWS)[number];
const VIEW_ICONS: Record<View, LucideIcon> = {
  overview: LayoutDashboard,
  errors: AlertTriangle,
  users: Users,
  payments: Wallet,
  delivery: Send,
  renewals: CalendarCheck,
  server: Gauge,
};

export function ItClient({
  canManage,
  account,
  showAdminLink,
}: {
  canManage: boolean;
  account: { email: string; role: "super_admin" | "ops_admin" | "it_admin" };
  showAdminLink: boolean;
}) {
  const dict = useDictionary();
  const shellT = dict.app.admin.shell;
  const roleLabel = account.role === "super_admin" ? shellT.roleSuper : account.role === "it_admin" ? shellT.roleIt : shellT.roleOps;
  const locale = useLocale();
  const t = dict.app.admin.it;
  const dateLocale = locale === "ar" ? "ar-EG" : "en-US";
  const params = useSearchParams();
  const rawView = params.get("view");
  const allowedViews = VIEWS.filter((v) => v !== "payments" || showAdminLink);
  const view: View = (allowedViews as readonly string[]).includes(rawView ?? "") ? (rawView as View) : "overview";
  const [payments, setPayments] = useState<PaymentsSummary | null>(null);
  const [paymentsFailed, setPaymentsFailed] = useState(false);
  const [data, setData] = useState<ItOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async (refresh = false) => {
    try {
      const res = await fetch(`/api/admin/it${refresh ? "?refresh=1" : ""}`, { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      setData((await res.json()) as ItOverview);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // First load on the next tick, then every minute.
    const first = setTimeout(() => void load(), 0);
    const id = setInterval(() => void load(), REFRESH_MS);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [load]);

  const navLabels = t.nav as Record<string, string>;
  const navShort = t.navShort as Record<string, string>;
  useEffect(() => {
    if (view !== "payments") return;
    let alive = true;
    fetch("/api/admin/it/payments", { cache: "no-store" })
      .then((r) => (r.ok ? (r.json() as Promise<PaymentsSummary>) : Promise.reject(new Error(String(r.status)))))
      .then((d) => alive && setPayments(d))
      .catch(() => alive && setPaymentsFailed(true));
    return () => {
      alive = false;
    };
  }, [view]);

  const items: ItNavItem[] = allowedViews.map((v) => ({
    key: v,
    label: navLabels[v] ?? v,
    shortLabel: navShort[v] ?? navLabels[v] ?? v,
    icon: VIEW_ICONS[v],
    href: v === "overview" ? "/admin/it" : `/admin/it?view=${v}`,
  }));

  const time = (iso: string) =>
    new Date(iso).toLocaleString(dateLocale, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

  const shell = (children: React.ReactNode) => (
    <ItShell title={navLabels[view] ?? t.title} items={items} active={view} account={{ email: account.email, roleLabel }} showAdminLink={showAdminLink}>
      {children}
    </ItShell>
  );

  if (loading && !data) return shell(<p className="text-sm text-text-secondary text-center py-8">{t.loading}</p>);
  if (!data) return shell(<p className="text-sm text-danger text-center py-8">{t.loadFailed}</p>);

  const probesDown = data.probes.filter((p) => p.configured && p.last && !p.last.ok);
  const lateCrons = data.crons.filter((c) => c.late);
  const certDays = daysUntil(data.expiry.certificate.validTo);
  const domainDays = daysUntil(data.expiry.domain.expiresOn);
  const renewalsSoon = data.renewals.filter((r) => (daysUntil(r.renewsOn) ?? 999) <= 30);
  const expiringCount =
    renewalsSoon.length + (certDays !== null && certDays <= 14 ? 1 : 0) + (domainDays !== null && domainDays <= 30 ? 1 : 0);
  const sum = (rows: { count: number }[]) => rows.reduce((a, r) => a + r.count, 0);

  const toolbar = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-text-secondary">{t.subtitle}</p>
      <div className="flex items-center gap-3">
        <p className="text-xs text-text-secondary">
          {failed ? <span className="text-danger">{t.loadFailed}</span> : t.updated.replace("{time}", time(data.generatedAt))}
        </p>
        <Button variant="secondary" size="sm" onClick={() => void load(true)}>
          {t.refresh}
        </Button>
      </div>
    </div>
  );

  let body: React.ReactNode = null;

  if (view === "overview") {
    body = (
      <>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard
            title={t.status.services}
            value={probesDown.length === 0 ? t.status.allUp : t.status.down.replace("{n}", String(probesDown.length))}
            icon={CheckCircle}
            color={probesDown.length ? "danger" : "success"}
            href="/admin/it"
          />
          <StatCard
            title={t.status.errors24h}
            value={fmtNum(data.errors.last24h)}
            icon={AlertTriangle}
            color={data.errors.last24h > 0 ? "danger" : "success"}
            href="/admin/it?view=errors"
          />
          <StatCard
            title={t.status.jobs}
            value={lateCrons.length === 0 ? t.status.onTime : t.status.late.replace("{n}", String(lateCrons.length))}
            icon={Clock}
            color={lateCrons.length ? "danger" : "success"}
            href="/admin/it?view=server"
          />
          <StatCard
            title={t.status.renewals}
            value={expiringCount === 0 ? t.status.nothingSoon : t.status.soon.replace("{n}", String(expiringCount))}
            icon={CalendarCheck}
            color={expiringCount ? "danger" : "success"}
            href="/admin/it?view=renewals"
          />
        </div>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard title={t.users.totalUsers} value={fmtNum(data.users.totalUsers)} icon={Users} href="/admin/it?view=users" />
          <StatCard title={t.users.active} value={fmtNum(data.users.presence.dau)} subtitle={t.users.activeSub.replace("{w}", fmtNum(data.users.presence.wau)).replace("{m}", fmtNum(data.users.presence.mau))} icon={TrendingUp} href="/admin/it?view=users" />
          <StatCard
            title={t.play.totalInstalls}
            value={data.play.totalUserInstalls !== null ? fmtNum(data.play.totalUserInstalls) : "—"}
            subtitle={data.play.totalUserInstalls === null ? (data.play.configured ? t.play.pending : t.play.notConfigured) : undefined}
            icon={Download}
            href="/admin/it?view=users"
          />
          <StatCard title={t.users.onlineNow} value={fmtNum(data.users.presence.onlineNow)} icon={Globe} color="success" />
        </div>
        <Card title={t.services.title} hint={t.services.hint}>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
            {data.probes.map((p) => (
              <ProbeCard key={p.name} p={p} label={(t.services.names as Record<string, string>)[p.name] ?? p.name} t={t.services} time={time} />
            ))}
          </div>
        </Card>
      </>
    );
  } else if (view === "errors") {
    body = (
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        <Card title={t.errors.title} hint={t.errors.hint}>
          <p className="text-2xl font-bold tabular-nums" dir="ltr">{fmtNum(data.errors.last24h)}</p>
          <p className="text-xs text-text-secondary mb-3">{t.errors.last24h}</p>
          <Bars rows={data.errors.byHour.map((h) => ({ key: h.hour, value: h.count }))} tone="danger" />
          <p className="text-[10px] text-text-secondary mt-1">{t.errors.window}</p>
        </Card>
        <div className="lg:col-span-2">
          <Card title={t.errors.recent}>
            {data.errors.recent.length === 0 ? (
              <Empty text={t.errors.none} />
            ) : (
              <ul className="divide-y divide-border">
                {data.errors.recent.map((e, i) => (
                  <li key={i} className="py-2.5 text-sm">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs truncate" dir="ltr">
                        {e.method} {e.path}
                      </span>
                      <span className="text-xs text-text-secondary shrink-0">{time(e.at)}</span>
                    </div>
                    <p className="text-xs text-danger mt-0.5 break-words" dir="ltr">{e.message}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    );
  } else if (view === "users") {
    const play = data.play;
    body = (
      <>
        <Card title={t.play.title} hint={t.play.hint}>
          {!play.configured ? (
            <Empty text={t.play.notConfigured} />
          ) : play.latestDay === null ? (
            <p className="text-sm text-text-secondary py-4">{play.error && play.error !== "bucket_not_found" ? t.play.error.replace("{e}", play.error) : t.play.pending}</p>
          ) : (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-3 gap-4 mb-4">
                <StatCard title={t.play.totalInstalls} value={fmtNum(play.totalUserInstalls ?? 0)} icon={Download} />
                <StatCard title={t.play.activeInstalls} value={fmtNum(play.activeDeviceInstalls ?? 0)} icon={CheckCircle} color="success" />
                <StatCard
                  title={t.play.installs30}
                  value={fmtNum(play.daily.reduce((a, d) => a + d.installs, 0))}
                  subtitle={t.play.uninstalls30.replace("{n}", fmtNum(play.daily.reduce((a, d) => a + d.uninstalls, 0)))}
                  icon={TrendingUp}
                />
              </div>
              <Bars rows={play.daily.map((d) => ({ key: d.day, value: d.installs }))} tone="accent" />
              <p className="text-[10px] text-text-secondary mt-1">{t.play.asOf.replace("{day}", play.latestDay)}</p>
            </>
          )}
        </Card>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard title={t.users.totalUsers} value={fmtNum(data.users.totalUsers)} icon={Users} />
          <StatCard title={t.users.totalStores} value={fmtNum(data.users.totalStores)} icon={Store} />
          <StatCard title={t.users.signups} value={fmtNum(data.users.signupsToday)} subtitle={t.users.signupsSub.replace("{w}", fmtNum(data.users.signups7d)).replace("{m}", fmtNum(data.users.signups30d))} icon={UserIcon} />
          <StatCard title={t.users.active} value={fmtNum(data.users.presence.dau)} subtitle={t.users.activeSub.replace("{w}", fmtNum(data.users.presence.wau)).replace("{m}", fmtNum(data.users.presence.mau))} icon={TrendingUp} color="success" />
          <StatCard title={t.users.onlineNow} value={fmtNum(data.users.presence.onlineNow)} icon={Globe} color="success" />
          <StatCard title={t.users.installs} value={fmtNum(data.users.devices.installsThisMonth)} subtitle={t.users.installsSub.replace("{d}", fmtNum(data.users.devices.installsToday)).replace("{w}", fmtNum(data.users.devices.installsThisWeek))} icon={Download} />
          <StatCard title={t.users.devices} value={fmtNum(data.users.devices.activeDevicesToday)} subtitle={t.users.devicesSub.replace("{a}", fmtNum(data.users.devices.byPlatform.android)).replace("{i}", fmtNum(data.users.devices.byPlatform.ios)).replace("{w}", fmtNum(data.users.devices.byPlatform.web))} icon={Phone} />
          <StatCard title={t.users.pushReady} value={fmtNum(data.users.pushTokens.android + data.users.pushTokens.ios)} subtitle={`Android ${fmtNum(data.users.pushTokens.android)} · iOS ${fmtNum(data.users.pushTokens.ios)}`} icon={Bell} />
        </div>
        <div className="grid md:grid-cols-2 gap-6 items-start">
          <Card title={t.users.signupTrend}>
            <Bars rows={data.users.signupsLast30d.map((r) => ({ key: r.day, value: r.count }))} tone="accent" />
          </Card>
          <Card title={t.users.versions}>
            {data.users.devices.appVersionDistribution.length === 0 ? (
              <Empty text="—" />
            ) : (
              <ul className="divide-y divide-border text-sm">
                {data.users.devices.appVersionDistribution.map((v) => (
                  <li key={`${v.platform}-${v.appVersion}`} className="py-2 flex items-center justify-between" dir="ltr">
                    <span>
                      {v.platform} {v.appVersion}
                    </span>
                    <span className="text-text-secondary tabular-nums">{fmtNum(v.count)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
        <InstallsCard rows={data.installs} t={t.installs} time={time} />
      </>
    );
  } else if (view === "payments") {
    body = <PaymentsView data={payments} failed={paymentsFailed} t={t.payments} time={time} />;
  } else if (view === "delivery") {
    body = (
      <div className="grid md:grid-cols-3 gap-6 items-start">
        <Card title={t.delivery.mail}>
          <OkErr ok={sum(data.delivery.mailOk)} err={sum(data.delivery.mailErr)} t={t.delivery} />
          <Bars rows={data.delivery.mailOk.map((r) => ({ key: r.day, value: r.count }))} tone="accent" />
        </Card>
        <Card title={t.delivery.push}>
          <OkErr ok={sum(data.delivery.pushOk)} err={sum(data.delivery.pushErr)} t={t.delivery} />
          <Bars rows={data.delivery.pushOk.map((r) => ({ key: r.day, value: r.count }))} tone="accent" />
        </Card>
        <Card title={t.ai.title}>
          <div className="grid grid-cols-2 gap-3">
            <StatCard title={t.ai.questions} value={fmtNum(data.ai.questions)} icon={Sparkle} />
            <StatCard title={t.ai.cost} value={`$${data.ai.estCostUsd.toFixed(2)}`} icon={DollarSign} />
          </div>
          <p className="text-xs text-text-secondary mt-3">
            {t.ai.stores.replace("{n}", fmtNum(data.ai.storesUsing)).replace("{month}", data.ai.month)}
          </p>
        </Card>
      </div>
    );
  } else if (view === "renewals") {
    body = (
      <>
        <div className="grid md:grid-cols-2 gap-6 items-start">
          <Card title={t.expiry.title} hint={t.expiry.hint}>
            <ul className="space-y-3 text-sm">
              <ExpiryRow
                label={t.expiry.certificate}
                detail={data.expiry.certificate.issuer ?? data.expiry.certificate.error ?? ""}
                date={data.expiry.certificate.validTo}
                days={certDays}
                warnAt={14}
                t={t.expiry}
                dateLocale={dateLocale}
              />
              <ExpiryRow
                label={`${t.expiry.domain} ${data.expiry.domain.name ?? ""}`}
                detail={data.expiry.domain.registrar ?? data.expiry.domain.error ?? ""}
                date={data.expiry.domain.expiresOn}
                days={domainDays}
                warnAt={30}
                t={t.expiry}
                dateLocale={dateLocale}
              />
            </ul>
            <p className="text-[10px] text-text-secondary mt-3">{t.expiry.checked.replace("{time}", time(data.expiry.checkedAt))}</p>
          </Card>
          <Card title={t.config.title} hint={t.config.hint}>
            <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-2 text-sm">
              {data.config.map((c) => (
                <li key={c.key} className="flex items-center justify-between gap-2">
                  <span className="truncate">{(t.config.items as Record<string, string>)[c.key] ?? c.key}</span>
                  <Pill tone={c.configured ? "good" : c.optional ? "muted" : "bad"}>
                    {c.configured ? t.config.set : c.optional ? t.config.off : t.config.missing}
                  </Pill>
                </li>
              ))}
            </ul>
          </Card>
        </div>
        <RenewalsCard renewals={data.renewals} canManage={canManage} t={t.renewals} dateLocale={dateLocale} onChange={() => void load()} />
      </>
    );
  } else {
    body = (
      <div className="grid md:grid-cols-2 gap-6 items-start">
        <Card title={t.server.title} hint={t.server.hint}>
          <Meter label={t.server.cpu} used={Math.min(1, data.system.loadAvg[0] / data.system.cpus)} text={`${data.system.loadAvg.map((n) => n.toFixed(2)).join(" / ")} · ${data.system.cpus} CPU`} />
          <Meter label={t.server.memory} used={1 - data.system.memFree / data.system.memTotal} text={`${fmtBytes(data.system.memTotal - data.system.memFree)} / ${fmtBytes(data.system.memTotal)}`} />
          {data.system.diskTotal !== null && data.system.diskFree !== null ? (
            <Meter label={t.server.disk} used={1 - data.system.diskFree / data.system.diskTotal} text={`${fmtBytes(data.system.diskTotal - data.system.diskFree)} / ${fmtBytes(data.system.diskTotal)}`} />
          ) : null}
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-sm mt-4" dir="ltr">
            <dt className="text-text-secondary">{t.server.appUptime}</dt>
            <dd>{fmtDuration(data.system.processUptimeSec)}</dd>
            <dt className="text-text-secondary">{t.server.hostUptime}</dt>
            <dd>{fmtDuration(data.system.uptimeSec)}</dd>
            <dt className="text-text-secondary">{t.server.appMemory}</dt>
            <dd>{fmtBytes(data.system.processRss)}</dd>
            <dt className="text-text-secondary">{t.server.version}</dt>
            <dd className="font-mono">{data.system.appVersion ?? "—"}</dd>
            <dt className="text-text-secondary">Node</dt>
            <dd className="font-mono">{data.system.node}</dd>
          </dl>
        </Card>
        <Card title={t.jobs.title} hint={t.jobs.hint}>
          <ul className="divide-y divide-border text-sm">
            {data.crons.map((c) => (
              <li key={c.path} className="py-2 flex items-center justify-between gap-2">
                <span className="font-mono text-xs truncate" dir="ltr">
                  {c.path.replace("/api/cron/", "")}
                </span>
                <span className="flex items-center gap-2 shrink-0">
                  <span className="text-xs text-text-secondary">{c.lastRunAt ? time(c.lastRunAt) : t.jobs.never}</span>
                  <Pill tone={c.late ? "warn" : "good"}>{c.late ? t.jobs.late : t.jobs.ok}</Pill>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    );
  }

  return shell(
    <div className="space-y-6">
      {toolbar}
      {body}
    </div>,
  );
}

type Tone = "good" | "warn" | "bad" | "muted";
const TONE_PILL: Record<Tone, string> = {
  good: "bg-green-50 text-success",
  warn: "bg-orange-50 text-orange-700",
  bad: "bg-red-50 text-danger",
  muted: "bg-bg-main text-text-secondary",
};

function Card({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  // Same card as the store dashboard (components/dashboard/LowStockAlert).
  return (
    <section className="bg-white rounded-xl p-5 shadow-sm border border-border">
      <h3 className="font-semibold">{title}</h3>
      {hint ? <p className="text-xs text-text-secondary mt-1 mb-4">{hint}</p> : <div className="mb-4" />}
      {children}
    </section>
  );
}

function Pill({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold whitespace-nowrap ${TONE_PILL[tone]}`}>{children}</span>;
}

function Empty({ text }: { text: string }) {
  return <p className="text-xs text-text-secondary text-center py-6">{text}</p>;
}

function Bars({ rows, tone }: { rows: { key: string; value: number }[]; tone: "accent" | "danger" }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="flex items-end gap-[2px] h-14" dir="ltr">
      {rows.map((r) => (
        <div
          key={r.key}
          title={r.key.includes("T") ? `${r.key.slice(0, 16).replace("T", " ")}: ${r.value}` : r.key.includes("·") ? r.key : `${r.key}: ${r.value}`}
          style={{ height: `${Math.max(3, (r.value / max) * 100)}%` }}
          className={`flex-1 rounded-sm ${r.value === 0 ? "bg-border" : tone === "danger" ? "bg-danger" : "bg-accent"}`}
        />
      ))}
    </div>
  );
}

function ProbeCard({
  p,
  label,
  t,
  time,
}: {
  p: ProbeSummary;
  label: string;
  t: { notConfigured: string; noData: string; up: string; down: string; uptime: string; p95: string };
  time: (iso: string) => string;
}) {
  const tone: Tone = !p.configured ? "muted" : !p.last ? "muted" : p.last.ok ? "good" : "bad";
  const max = Math.max(1, ...p.hourly.map((h) => h.avgMs ?? 0));
  return (
    <div className="rounded-xl border border-border p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold">{label}</p>
        <Pill tone={tone}>{!p.configured ? t.notConfigured : !p.last ? t.noData : p.last.ok ? t.up : t.down}</Pill>
      </div>
      {p.configured && p.last ? (
        <>
          <p className="text-xl font-bold mt-1 tabular-nums" dir="ltr">
            {p.last.ms} ms
          </p>
          <p className="text-[10px] text-text-secondary" dir="ltr">
            {t.uptime} {p.uptime24h ?? "—"}% · p50 {p.p50ms ?? "—"} ms · {t.p95} {p.p95ms ?? "—"} ms
          </p>
          {!p.last.ok && p.last.detail ? (
            <p className="text-[10px] text-danger mt-0.5 truncate" dir="ltr">
              {p.last.detail}
            </p>
          ) : null}
          <div className="flex items-end gap-[2px] h-8 mt-2" dir="ltr">
            {p.hourly.map((h) => (
              <div
                key={h.hour}
                title={`${time(h.hour)}: ${h.avgMs ?? "—"} ms${h.failures ? `, ${h.failures} ✕` : ""}`}
                style={{ height: `${h.avgMs ? Math.max(8, (h.avgMs / max) * 100) : 8}%` }}
                className={`flex-1 rounded-sm ${h.failures ? "bg-danger" : h.avgMs ? "bg-accent" : "bg-border"}`}
              />
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}

function OkErr({ ok, err, t }: { ok: number; err: number; t: { sent: string; failed: string; days: string } }) {
  return (
    <div className="flex items-baseline gap-4 mb-2" dir="ltr">
      <span className="text-xl font-bold tabular-nums">{fmtNum(ok)}</span>
      <span className="text-[11px] text-text-secondary">{t.sent}</span>
      <span className={`text-sm font-semibold tabular-nums ${err ? "text-danger" : "text-text-secondary"}`}>{fmtNum(err)}</span>
      <span className="text-[11px] text-text-secondary">{t.failed}</span>
      <span className="text-[10px] text-text-secondary ms-auto">{t.days}</span>
    </div>
  );
}

function Meter({ label, used, text }: { label: string; used: number; text: string }) {
  const pct = Math.round(Math.max(0, Math.min(1, used)) * 100);
  const color = pct >= 90 ? "bg-danger" : pct >= 75 ? "bg-orange-400" : "bg-accent";
  return (
    <div className="mb-2.5">
      <div className="flex items-center justify-between text-xs mb-1">
        <span>{label}</span>
        <span className="text-text-secondary" dir="ltr">
          {pct}% · {text}
        </span>
      </div>
      <div className="h-2 rounded-full bg-bg-main overflow-hidden">
        <div className={`h-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function ExpiryRow({
  label,
  detail,
  date,
  days,
  warnAt,
  t,
  dateLocale,
}: {
  label: string;
  detail: string;
  date: string | null;
  days: number | null;
  warnAt: number;
  t: { daysLeft: string; expired: string; unknown: string };
  dateLocale: string;
}) {
  const tone: Tone = days === null ? "muted" : days < 0 ? "bad" : days <= warnAt ? "warn" : "good";
  return (
    <li className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="font-medium truncate">{label}</p>
        <p className="text-[11px] text-text-secondary truncate" dir="ltr">
          {date ? new Date(date).toLocaleDateString(dateLocale, { year: "numeric", month: "short", day: "numeric" }) : ""} {detail}
        </p>
      </div>
      <Pill tone={tone}>{days === null ? t.unknown : days < 0 ? t.expired : t.daysLeft.replace("{n}", String(days))}</Pill>
    </li>
  );
}

const CATEGORIES = ["store", "domain", "server", "api", "other"] as const;

function RenewalsCard({
  renewals,
  canManage,
  t,
  dateLocale,
  onChange,
}: {
  renewals: Renewal[];
  canManage: boolean;
  t: {
    title: string;
    hint: string;
    empty: string;
    add: string;
    name: string;
    category: string;
    renewsOn: string;
    cost: string;
    notes: string;
    save: string;
    cancel: string;
    edit: string;
    remove: string;
    removeConfirm: string;
    failed: string;
    daysLeft: string;
    overdue: string;
    categories: Record<string, string>;
  };
  dateLocale: string;
  onChange: () => void;
}) {
  const [editing, setEditing] = useState<Renewal | "new" | null>(null);
  const [form, setForm] = useState({ name: "", category: "other", renewsOn: "", cost: "", notes: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const open = (r: Renewal | "new") => {
    setEditing(r);
    setError(null);
    setForm(
      r === "new"
        ? { name: "", category: "other", renewsOn: "", cost: "", notes: "" }
        : { name: r.name, category: r.category, renewsOn: r.renewsOn, cost: r.cost ?? "", notes: r.notes ?? "" },
    );
  };

  const save = async () => {
    if (busy || !form.name.trim() || !isDateOnly(form.renewsOn)) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(editing === "new" ? "/api/admin/it/renewals" : `/api/admin/it/renewals/${(editing as Renewal).id}`, {
        method: editing === "new" ? "POST" : "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(form),
      });
      if (!res.ok) {
        // VALIDATION_ERROR → the server's localised message; else the generic one.
        const j = await res.json().catch(() => ({}));
        setError(apiErrorMessage(j, t.failed, () => t.failed));
        return;
      }
      setEditing(null);
      onChange();
    } catch {
      setError(t.failed);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (r: Renewal) => {
    if (!window.confirm(t.removeConfirm.replace("{name}", r.name))) return;
    const res = await fetch(`/api/admin/it/renewals/${r.id}`, { method: "DELETE" });
    if (res.ok) onChange();
  };

  const input = "w-full rounded-lg border border-border px-3 py-2 text-sm bg-white";

  return (
    <Card title={t.title} hint={t.hint}>
      {renewals.length === 0 ? (
        <Empty text={t.empty} />
      ) : (
        <ul className="divide-y divide-border">
          {renewals.map((r) => {
            const d = daysUntil(r.renewsOn);
            const tone: Tone = d === null ? "muted" : d < 0 ? "bad" : d <= 7 ? "bad" : d <= 30 ? "warn" : "good";
            return (
              <li key={r.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium">
                    {r.name} <span className="text-[11px] text-text-secondary">· {t.categories[r.category] ?? r.category}</span>
                  </p>
                  <p className="text-[11px] text-text-secondary">
                    {new Date(r.renewsOn).toLocaleDateString(dateLocale, { year: "numeric", month: "short", day: "numeric" })}
                    {r.cost ? ` · ${r.cost}` : ""}
                    {r.notes ? ` · ${r.notes}` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Pill tone={tone}>{d !== null && d < 0 ? t.overdue : t.daysLeft.replace("{n}", String(d))}</Pill>
                  {canManage ? (
                    <>
                      <button type="button" onClick={() => open(r)} className="text-xs text-accent hover:underline">
                        {t.edit}
                      </button>
                      <button type="button" onClick={() => void remove(r)} className="text-xs text-danger hover:underline">
                        {t.remove}
                      </button>
                    </>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {canManage && editing === null ? (
        <button
          type="button"
          onClick={() => open("new")}
          className="mt-3 px-3 py-2 rounded-lg bg-accent text-white text-xs font-semibold hover:opacity-90"
        >
          {t.add}
        </button>
      ) : null}

      {canManage && editing !== null ? (
        <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2 rounded-xl border border-border p-3">
          <label className="text-xs space-y-1">
            <span>{t.name}</span>
            <input className={input} value={form.name} maxLength={120} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          </label>
          <label className="text-xs space-y-1">
            <span>{t.category}</span>
            <select className={input} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {t.categories[c]}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs space-y-1">
            <span>{t.renewsOn}</span>
            <input type="date" className={input} value={form.renewsOn} onChange={(e) => setForm({ ...form, renewsOn: e.target.value })} />
          </label>
          <label className="text-xs space-y-1">
            <span>{t.cost}</span>
            <input className={input} value={form.cost} maxLength={60} onChange={(e) => setForm({ ...form, cost: e.target.value })} />
          </label>
          <label className="text-xs space-y-1 sm:col-span-2">
            <span>{t.notes}</span>
            <input className={input} value={form.notes} maxLength={500} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </label>
          {error ? <p className="text-xs text-danger sm:col-span-2">{error}</p> : null}
          <div className="flex gap-2 sm:col-span-2">
            <button
              type="button"
              disabled={busy || !form.name.trim() || !isDateOnly(form.renewsOn)}
              onClick={() => void save()}
              className="px-3 py-2 rounded-lg bg-accent text-white text-xs font-semibold disabled:opacity-50"
            >
              {t.save}
            </button>
            <button type="button" onClick={() => setEditing(null)} className="px-3 py-2 rounded-lg border border-border text-xs">
              {t.cancel}
            </button>
          </div>
        </div>
      ) : null}
    </Card>
  );
}

function InstallsCard({
  rows,
  t,
  time,
}: {
  rows: InstallRow[];
  t: {
    title: string;
    hint: string;
    empty: string;
    showDemo: string;
    person: string;
    store: string;
    device: string;
    installed: string;
    lastSeen: string;
    status: string;
    signedIn: string;
    signedOut: string;
    total: string;
    roles: Record<string, string>;
  };
  time: (iso: string) => string;
}) {
  const [showDemo, setShowDemo] = useState(false);
  const visible = rows.filter((r) => showDemo || !r.demo);
  return (
    <Card title={t.title} hint={t.hint}>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <p className="text-sm font-medium">{t.total.replace("{n}", fmtNum(visible.length))}</p>
        <label className="inline-flex items-center gap-2 text-xs text-text-secondary">
          <input type="checkbox" checked={showDemo} onChange={(e) => setShowDemo(e.target.checked)} />
          {t.showDemo}
        </label>
      </div>
      {visible.length === 0 ? (
        <Empty text={t.empty} />
      ) : (
        <div className="overflow-x-auto -mx-5 px-5">
          <table className="w-full text-sm min-w-[720px]">
            <thead>
              <tr className="text-xs text-text-secondary border-b border-border">
                <th className="text-start font-medium py-2">{t.person}</th>
                <th className="text-start font-medium py-2">{t.store}</th>
                <th className="text-start font-medium py-2">{t.device}</th>
                <th className="text-start font-medium py-2">{t.installed}</th>
                <th className="text-start font-medium py-2">{t.lastSeen}</th>
                <th className="text-start font-medium py-2">{t.status}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {visible.map((r, i) => (
                <tr key={`${r.email}-${r.firstSeen}-${i}`}>
                  <td className="py-2.5">
                    <p><span dir="ltr">{r.email}</span></p>
                    {r.name ? <p className="text-xs text-text-secondary">{r.name}</p> : null}
                  </td>
                  <td className="py-2.5">
                    <p>{r.store ?? "—"}</p>
                    {r.role ? <p className="text-xs text-text-secondary">{t.roles[r.role] ?? r.role}</p> : null}
                  </td>
                  <td className="py-2.5">
                    <p>
                      <span dir="ltr">
                        {r.platform === "ios" ? "iOS" : "Android"} {r.appVersion ?? ""}
                      </span>
                    </p>
                    {r.deviceName ? (
                      <p className="text-xs text-text-secondary">
                        <span dir="ltr">{r.deviceName}</span>
                      </p>
                    ) : null}
                  </td>
                  <td className="py-2.5 text-xs whitespace-nowrap">{time(r.firstSeen)}</td>
                  <td className="py-2.5 text-xs whitespace-nowrap">{r.lastSeen ? time(r.lastSeen) : "—"}</td>
                  <td className="py-2.5">
                    <Pill tone={r.active ? "good" : "muted"}>{r.active ? t.signedIn : t.signedOut}</Pill>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function PaymentsView({
  data,
  failed,
  t,
  time,
}: {
  data: PaymentsSummary | null;
  failed: boolean;
  t: {
    loading: string;
    failed: string;
    currency: string;
    thisMonth: string;
    thisMonthSub: string;
    last30: string;
    allTime: string;
    pending: string;
    pendingSub: string;
    paying: string;
    trials: string;
    trialsSub: string;
    expired: string;
    failed30: string;
    monthly: string;
    plans: string;
    recent: string;
    recentHint: string;
    empty: string;
    store: string;
    amount: string;
    provider: string;
    status: string;
    date: string;
    statuses: Record<string, string>;
    planNames: Record<string, string>;
    subStatuses: Record<string, string>;
  };
  time: (iso: string) => string;
}) {
  if (failed) return <p className="text-sm text-danger text-center py-8">{t.failed}</p>;
  if (!data) return <p className="text-sm text-text-secondary text-center py-8">{t.loading}</p>;
  const money = (n: number) => `${fmtNum(n)} ${t.currency}`;
  const tone = (st: string): Tone =>
    st === "succeeded" ? "good" : st === "failed" ? "bad" : st === "pending" ? "warn" : "muted";
  return (
    <>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard title={t.thisMonth} value={money(data.collectedThisMonth)} subtitle={t.thisMonthSub.replace("{n}", fmtNum(data.paymentsThisMonth))} icon={Wallet} color="success" />
        <StatCard title={t.last30} value={money(data.collectedLast30d)} icon={TrendingUp} />
        <StatCard title={t.allTime} value={money(data.collectedAllTime)} icon={DollarSign} />
        <StatCard title={t.pending} value={money(data.pending.amount)} subtitle={t.pendingSub.replace("{n}", fmtNum(data.pending.count))} icon={Clock} color={data.pending.count ? "danger" : "accent"} />
        <StatCard title={t.paying} value={fmtNum(data.payingStores)} icon={Store} color="success" />
        <StatCard title={t.trials} value={fmtNum(data.trialing)} subtitle={t.trialsSub.replace("{n}", fmtNum(data.trialsEndingIn7d))} icon={CalendarCheck} />
        <StatCard title={t.expired} value={fmtNum(data.expired)} icon={AlertTriangle} color={data.expired ? "danger" : "accent"} />
        <StatCard title={t.failed30} value={fmtNum(data.failed30d)} icon={AlertTriangle} color={data.failed30d ? "danger" : "accent"} />
      </div>
      <div className="grid md:grid-cols-2 gap-6 items-start">
        <Card title={t.monthly}>
          <Bars rows={data.monthly.map((m) => ({ key: `${m.month} · ${money(m.amount)}`, value: m.amount }))} tone="accent" />
          <div className="flex justify-between text-[10px] text-text-secondary mt-1" dir="ltr">
            <span>{data.monthly[0]?.month}</span>
            <span>{data.monthly[data.monthly.length - 1]?.month}</span>
          </div>
        </Card>
        <Card title={t.plans}>
          {data.byPlan.length === 0 ? (
            <Empty text="—" />
          ) : (
            <ul className="divide-y divide-border text-sm">
              {data.byPlan.map((p) => (
                <li key={`${p.plan}-${p.status}`} className="py-2 flex items-center justify-between gap-2">
                  <span>
                    {t.planNames[p.plan] ?? p.plan} · <span className="text-text-secondary">{t.subStatuses[p.status] ?? p.status}</span>
                  </span>
                  <span className="tabular-nums font-medium">{fmtNum(p.count)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      <Card title={t.recent} hint={t.recentHint}>
        {data.recent.length === 0 ? (
          <Empty text={t.empty} />
        ) : (
          <div className="overflow-x-auto -mx-5 px-5">
            <table className="w-full text-sm min-w-[640px]">
              <thead>
                <tr className="text-xs text-text-secondary border-b border-border">
                  <th className="text-start font-medium py-2">{t.store}</th>
                  <th className="text-start font-medium py-2">{t.amount}</th>
                  <th className="text-start font-medium py-2">{t.provider}</th>
                  <th className="text-start font-medium py-2">{t.status}</th>
                  <th className="text-start font-medium py-2">{t.date}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {data.recent.map((p, i) => (
                  <tr key={i}>
                    <td className="py-2.5">
                      <p>{p.store}</p>
                      {p.ownerEmail ? (
                        <p className="text-xs text-text-secondary">
                          <span dir="ltr">{p.ownerEmail}</span>
                        </p>
                      ) : null}
                    </td>
                    <td className="py-2.5 tabular-nums">{money(p.amountEgp)}</td>
                    <td className="py-2.5">{p.provider === "easykash" ? "EasyKash" : "Paymob"}</td>
                    <td className="py-2.5">
                      <Pill tone={tone(p.status)}>{t.statuses[p.status] ?? p.status}</Pill>
                      {p.failureReason ? <p className="text-[10px] text-danger mt-0.5">{p.failureReason}</p> : null}
                    </td>
                    <td className="py-2.5 text-xs">{time(p.settledAt ?? p.attemptedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
