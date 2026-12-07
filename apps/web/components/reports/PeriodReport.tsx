"use client";

// Daily / weekly / monthly roll-up report — the web twin of the mobile screens
// apps/mobile/src/app/(app)/reports/{daily,weekly,monthly}.tsx + ReportBody.
//
// Opened from a report notification (`/reports/daily?period=YYYY-MM-DD`,
// `/reports/weekly?period=YYYY-Www`, `/reports/monthly?period=YYYY-MM`, see
// app/api/cron/reports-tick) or from
// the links on /reports. Numbers come from GET /api/reports/{kind}, which
// reuses loadInsightsOverview — the same figures the dashboard shows for the
// same window. The UI never recomputes them.

import { useEffect, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { StatCard } from "@/components/dashboard/StatCard";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { Button } from "@/components/ui/Button";
import { UserText } from "@/components/ui/UserText";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { formatCurrency, formatDate } from "@/lib/i18n/format";
import type { Locale } from "@/lib/i18n/config";
import { can } from "@/lib/permissions";
import {
  ChevronLeft,
  ChevronRight,
  DollarSign,
  RotateCcw,
  ShoppingCart,
  TrendingUp,
  Wallet,
  Percent,
  AlertCircle,
} from "@/lib/icons";
import {
  comparePeriods,
  currentPeriod,
  defaultPeriod,
  isValidPeriod,
  parseDay,
  shiftPeriod,
  type ReportKind,
} from "@/lib/reports/periods";
import { localDateString } from "@/lib/forms/dates";

interface ReportOverview {
  metrics: {
    currentRevenue: number;
    lastRevenue: number;
    revenueGrowth: number;
    totalRevenue: number;
    totalCostOfGoods: number;
    totalExpenses: number;
    grossProfit: number;
    netProfit: number;
    totalDiscounts: number;
    discountPercent: number;
    totalSales: number;
    totalReturns: number;
  };
  trendData?: Array<{ date: string; revenue: number; count: number }>;
  topProducts: Array<{
    id: string;
    name: string;
    brand: string | null;
    qty: number;
    revenue: number;
  }>;
  categoryChartData: Array<{ name: string; value: number }>;
}

interface ReportResponse {
  kind: ReportKind;
  period: string;
  window: {
    from: string;
    to: string;
    year: number;
    week?: number;
    month?: number;
    day?: number;
  };
  overview: ReportOverview;
}

type LoadState =
  | { status: "loading" }
  | { status: "error"; invalid: boolean }
  | { status: "ready"; data: ReportResponse };

function fill(s: string, vars: Record<string, string | number>): string {
  return s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? `{${k}}`));
}

function monthLabel(year: number, month: number, locale: Locale): string {
  try {
    return new Intl.DateTimeFormat(locale === "en" ? "en-EG-u-nu-latn" : "ar-EG-u-nu-latn", {
      month: "long",
      year: "numeric",
    }).format(new Date(year, month - 1, 1));
  } catch {
    return `${year}-${String(month).padStart(2, "0")}`;
  }
}

async function requestReport(kind: ReportKind, period: string): Promise<LoadState> {
  try {
    const res = await fetch(`/api/reports/${kind}?period=${encodeURIComponent(period)}`, {
      cache: "no-store",
    });
    if (!res.ok) return { status: "error", invalid: res.status === 400 };
    return { status: "ready", data: (await res.json()) as ReportResponse };
  } catch {
    return { status: "error", invalid: false };
  }
}

export function PeriodReport({ kind, rawPeriod }: { kind: ReportKind; rawPeriod: string | null }) {
  const dict = useDictionary();
  const locale = useLocale();
  const t = dict.app.periodReports;
  const { data: session, status: sessionStatus } = useSession();
  const principal = session?.user
    ? { role: session.user.role, permissions: session.user.permissions }
    : null;
  // The reports carry net profit and costs — same gate as /insights.
  const allowed = can(principal, "view_insights");

  const period = (rawPeriod ?? "").trim() || defaultPeriod(kind);
  const valid = isValidPeriod(kind, period);
  // The page re-mounts this component per period (`key`), so the initial
  // state is the only "reset" needed; a malformed id never hits the API.
  const [state, setState] = useState<LoadState>(
    valid ? { status: "loading" } : { status: "error", invalid: true },
  );

  const retry = () => {
    setState({ status: "loading" });
    void requestReport(kind, period).then(setState);
  };

  useEffect(() => {
    if (sessionStatus !== "authenticated" || !allowed || !valid) return;
    let alive = true;
    void requestReport(kind, period).then((next) => {
      if (alive) setState(next);
    });
    return () => {
      alive = false;
    };
  }, [sessionStatus, allowed, valid, kind, period]);

  const title =
    kind === "daily" ? t.dailyTitle : kind === "weekly" ? t.weeklyTitle : t.monthlyTitle;
  const data = state.status === "ready" ? state.data : null;
  const subtitle = data
    ? kind === "daily"
      ? formatDate(parseDay(period) ?? period, locale)
      : kind === "weekly"
        ? `${formatDate(data.window.from, locale)} – ${formatDate(data.window.to, locale)}`
        : monthLabel(data.window.year, data.window.month ?? 1, locale)
    : period;
  const prevLabel = kind === "daily" ? t.prevDay : kind === "weekly" ? t.prevWeek : t.prevMonth;
  const nextLabel = kind === "daily" ? t.nextDay : kind === "weekly" ? t.nextWeek : t.nextMonth;

  const prev = valid ? shiftPeriod(kind, period, -1) : null;
  const nextRaw = valid ? shiftPeriod(kind, period, 1) : null;
  const latest = currentPeriod(kind);
  const next = nextRaw && comparePeriods(nextRaw, latest) <= 0 ? nextRaw : null;
  const inProgress = valid && comparePeriods(period, latest) >= 0;
  const base = `/reports/${kind}?period=`;

  return (
    <div className="max-w-5xl mx-auto space-y-5">
      <Link
        href="/reports"
        className="inline-flex items-center gap-1 text-sm text-text-secondary hover:text-accent"
      >
        <ChevronLeft className="w-4 h-4 rtl:rotate-180" />
        {t.back}
      </Link>

      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-text-primary leading-tight">{title}</h1>
          <p className="text-sm text-text-secondary mt-0.5 tabular-nums">{subtitle}</p>
        </div>
        {allowed && valid && (
          <nav className="flex items-center gap-2">
            <PeriodLink
              href={prev ? base + prev : null}
              label={prevLabel}
              dir="prev"
            />
            <PeriodLink
              href={next ? base + next : null}
              label={nextLabel}
              dir="next"
            />
          </nav>
        )}
      </header>

      {sessionStatus === "authenticated" && !allowed ? (
        <div className="bg-bg-card border border-border rounded-xl p-8 text-center text-text-secondary">
          {t.notAllowed}
        </div>
      ) : state.status === "loading" ? (
        <PageSkeleton chart rows={4} />
      ) : state.status === "error" ? (
        <div className="bg-bg-card border border-border rounded-xl p-8 text-center space-y-3">
          <AlertCircle className="w-8 h-8 mx-auto text-text-secondary" />
          <p className="font-medium text-text-primary">{t.error.title}</p>
          <p className="text-sm text-text-secondary">
            {state.invalid ? t.error.invalidPeriod : t.error.generic}
          </p>
          {!state.invalid && (
            <Button variant="secondary" onClick={retry}>
              {t.retry}
            </Button>
          )}
        </div>
      ) : (
        <>
          {inProgress && (
            <p className="text-sm text-text-secondary bg-bg-card border border-border rounded-lg px-4 py-2">
              {t.inProgress}
            </p>
          )}
          <ReportBody overview={state.data.overview} locale={locale} t={t} from={state.data.window.from} />
        </>
      )}
    </div>
  );
}

function PeriodLink({
  href,
  label,
  dir,
}: {
  href: string | null;
  label: string;
  dir: "prev" | "next";
}) {
  // Previous points "back" in reading direction: right in Arabic, left in English.
  const Icon = dir === "prev" ? ChevronLeft : ChevronRight;
  const cls =
    "inline-flex items-center gap-1 h-9 px-3 rounded-lg border border-border bg-white text-sm";
  const inner = (
    <>
      {dir === "prev" && <Icon className="w-4 h-4 rtl:rotate-180" />}
      <span>{label}</span>
      {dir === "next" && <Icon className="w-4 h-4 rtl:rotate-180" />}
    </>
  );
  if (!href) {
    return (
      <span aria-disabled className={`${cls} text-text-secondary opacity-50 cursor-not-allowed`}>
        {inner}
      </span>
    );
  }
  return (
    <Link href={href} className={`${cls} text-text-primary hover:border-accent hover:text-accent`}>
      {inner}
    </Link>
  );
}

type Copy = ReturnType<typeof useDictionary>["app"]["periodReports"];

function ReportBody({ overview, locale, t, from }: { overview: ReportOverview; locale: Locale; t: Copy; from: string }) {
  const m = overview.metrics;
  const money = (n: number) => formatCurrency(n, locale);
  const top = overview.topProducts.slice(0, 5);
  const cats = overview.categoryChartData.slice(0, 5);
  const catTotal = cats.reduce((s, c) => s + c.value, 0) || 1;
  const trend = overview.trendData ?? [];
  const trendMax = Math.max(1, ...trend.map((d) => d.revenue));
  const growth =
    m.lastRevenue > 0
      ? fill(t.kpi.vsLast, {
          pct: `${m.revenueGrowth >= 0 ? "+" : ""}${m.revenueGrowth.toFixed(1)}`,
        })
      : undefined;

  return (
    <div className="space-y-5">
      <section className="grid grid-cols-2 lg:grid-cols-3 gap-4">
        <StatCard
          title={t.kpi.revenue}
          value={money(m.totalRevenue)}
          subtitle={growth}
          icon={DollarSign}
          color="success"
        />
        <StatCard title={t.kpi.sales} value={String(m.totalSales)} icon={ShoppingCart} color="accent" />
        <StatCard
          title={t.kpi.netProfit}
          value={money(m.netProfit)}
          icon={TrendingUp}
          color={(m.netProfit ?? 0) >= 0 ? "success" : "danger"}
        />
        <StatCard title={t.kpi.returns} value={String(m.totalReturns)} icon={RotateCcw} color="danger" />
        <StatCard title={t.kpi.expenses} value={money(m.totalExpenses)} icon={Wallet} color="danger" />
        <StatCard
          title={t.kpi.discounts}
          value={money(m.totalDiscounts)}
          subtitle={
            m.totalRevenue > 0
              ? fill(t.kpi.discountsPct, { pct: m.discountPercent.toFixed(1) })
              : undefined
          }
          icon={Percent}
          color="accent"
        />
      </section>

      {trend.length >= 2 && (
        <Card title={t.sections.trend}>
          <div className="flex items-end gap-1 h-24" dir="ltr">
            {trend.map((d, i) => {
              const pct = d.revenue === 0 ? 4 : Math.max(10, Math.round((d.revenue / trendMax) * 100));
              // The overview labels days "MMM dd" with no year ("Nov 23"), which
              // Date parses as 2001. The series is one bar per day starting at
              // window.from, so derive each bar's real date from its position.
              const day = new Date(`${from.slice(0, 10)}T12:00:00`);
              day.setDate(day.getDate() + i);
              return (
                <div
                  key={d.date}
                  className="flex-1 h-full flex items-end"
                  title={`${formatDate(localDateString(day), locale)} — ${money(d.revenue)}`}
                >
                  <div className="w-full bg-accent rounded-sm" style={{ height: `${pct}%` }} />
                </div>
              );
            })}
          </div>
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card title={t.sections.topProducts}>
          {top.length === 0 ? (
            <p className="text-sm text-text-secondary py-4 text-center">{t.noSales}</p>
          ) : (
            <ul className="divide-y divide-border">
              {top.map((p, i) => (
                <li key={p.id} className="flex items-center gap-3 py-3">
                  <span className="w-6 h-6 rounded-md border border-border text-text-secondary text-[11px] font-bold flex items-center justify-center shrink-0">
                    {i + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <UserText as="p" className="text-sm font-medium text-text-primary truncate">
                      {p.name}
                    </UserText>
                    <p className="text-xs text-text-secondary truncate">
                      {p.brand ? (
                        <>
                          <UserText>{p.brand}</UserText>
                          {" · "}
                        </>
                      ) : null}
                      {fill(t.productQty, { n: p.qty })}
                    </p>
                  </div>
                  <span className="text-sm font-semibold text-text-primary tabular-nums whitespace-nowrap">
                    {money(p.revenue)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {cats.length > 0 && (
          <Card title={t.sections.byCategory}>
            <ul className="space-y-3">
              {cats.map((c, i) => (
                <li key={`${c.name}-${i}`} className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <UserText className="font-medium text-text-primary truncate">{c.name}</UserText>
                    <span className="font-semibold tabular-nums whitespace-nowrap">{money(c.value)}</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-border overflow-hidden">
                    <div
                      className="h-full bg-accent rounded-full"
                      style={{ width: `${((c.value / catTotal) * 100).toFixed(1)}%` }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>

      <Card title={t.sections.comparison}>
        <dl className="divide-y divide-border text-sm">
          <Row label={t.kpi.lastPeriod} value={money(m.lastRevenue)} />
          <Row label={t.kpi.grossProfit} value={money(m.grossProfit)} />
          <Row label={t.kpi.cogs} value={money(m.totalCostOfGoods)} />
        </dl>
      </Card>
    </div>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="bg-white rounded-xl border border-border shadow-sm p-5">
      <h2 className="text-sm font-semibold text-text-primary mb-3">{title}</h2>
      {children}
    </section>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5">
      <dt className="text-text-secondary">{label}</dt>
      <dd className="font-semibold text-text-primary tabular-nums">{value}</dd>
    </div>
  );
}
