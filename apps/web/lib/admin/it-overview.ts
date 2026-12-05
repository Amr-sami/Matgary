// GET /api/admin/it payload — everything the IT dashboard shows, in one call.
//
// Sources: Redis telemetry (probes, errors, mail/push counters, cron pokes),
// the admin DB (users, devices, push tokens, AI usage, renewals), node:os /
// statfs for the host, and the cached certificate/domain lookups.

import os from "node:os";
import { statfs } from "node:fs/promises";
import { asc, sql } from "drizzle-orm";
import { getAdminDb } from "./db";
import { estimateCostUsd } from "./ai-usage";
import { getDeviceAnalytics, getPlatformPresence, type DeviceAnalytics, type PresenceSnapshot } from "./presence-analytics";
import { itRenewals } from "@/lib/db/schema";
import { getConfigStatus, getExpiryInfo, type ConfigItem, type ExpiryInfo } from "@/lib/it/integrations";
import { getPlayStats, type PlayStats } from "@/lib/it/play-stats";
import { listInstalls, type InstallRow } from "./it-business";
import { PROBES, probeConfigured, type ProbeName } from "@/lib/it/probes";
import {
  readCronRuns,
  readDaily,
  readErrorsByHour,
  readProbe,
  readRecentErrors,
  type ServerErrorSample,
} from "@/lib/it/telemetry";

/** Every scheduled job (docker-compose.prod.yml) and how often it should run. */
export const CRON_JOBS: { path: string; everyMin: number }[] = [
  { path: "/api/cron/it-probe", everyMin: 5 },
  { path: "/api/cron/attendance-late-sweep", everyMin: 5 },
  { path: "/api/cron/digest-tick", everyMin: 15 },
  { path: "/api/cron/reports-tick", everyMin: 15 },
  { path: "/api/cron/collections-tick", everyMin: 15 },
  { path: "/api/cron/admin-session-cleanup", everyMin: 15 },
  { path: "/api/cron/low-stock-sweep", everyMin: 60 },
  { path: "/api/cron/billing-reminders", everyMin: 1440 },
  { path: "/api/cron/notifications-digest", everyMin: 1440 },
  { path: "/api/cron/recurring-expenses", everyMin: 1440 },
  { path: "/api/cron/activity-log-cleanup", everyMin: 1440 },
  { path: "/api/cron/demo-cleanup", everyMin: 1440 },
];

export interface ProbeSummary {
  name: ProbeName;
  configured: boolean;
  last: { at: string; ms: number; ok: boolean; detail?: string } | null;
  /** % of successful samples in the last 24 h; null = no samples. */
  uptime24h: number | null;
  p50ms: number | null;
  p95ms: number | null;
  /** Hourly average latency, last 24 h (oldest first); null = no sample that hour. */
  hourly: { hour: string; avgMs: number | null; failures: number }[];
}

export interface ItOverview {
  generatedAt: string;
  system: {
    hostname: string;
    uptimeSec: number;
    processUptimeSec: number;
    loadAvg: [number, number, number];
    cpus: number;
    memTotal: number;
    memFree: number;
    processRss: number;
    diskTotal: number | null;
    diskFree: number | null;
    node: string;
    appVersion: string | null;
    env: string;
  };
  probes: ProbeSummary[];
  errors: { last24h: number; byHour: { hour: string; count: number }[]; recent: ServerErrorSample[] };
  delivery: {
    mailOk: { day: string; count: number }[];
    mailErr: { day: string; count: number }[];
    pushOk: { day: string; count: number }[];
    pushErr: { day: string; count: number }[];
  };
  crons: { path: string; everyMin: number; lastRunAt: string | null; late: boolean }[];
  users: {
    totalUsers: number;
    totalStores: number;
    signupsToday: number;
    signups7d: number;
    signups30d: number;
    signupsLast30d: { day: string; count: number }[];
    presence: PresenceSnapshot;
    devices: DeviceAnalytics;
    pushTokens: { android: number; ios: number; disabled: number };
  };
  ai: { month: string; questions: number; estCostUsd: number; storesUsing: number };
  /** Google Play install statistics (lib/it/play-stats). */
  play: PlayStats;
  /** Mobile installs with the person behind each (newest first). */
  installs: InstallRow[];
  expiry: ExpiryInfo;
  config: ConfigItem[];
  renewals: { id: string; name: string; category: string; renewsOn: string; cost: string | null; notes: string | null }[];
}

const pct = (arr: number[], p: number) => {
  if (arr.length === 0) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!;
};

async function summarizeProbe(name: ProbeName): Promise<ProbeSummary> {
  const configured = probeConfigured(name);
  const samples = await readProbe(name, 400); // > 24 h at 5 min
  const since = Date.now() - 24 * 3_600_000;
  const day = samples.filter((s) => Date.parse(s.at) >= since);
  const okMs = day.filter((s) => s.ok).map((s) => s.ms);
  const hourly: ProbeSummary["hourly"] = [];
  const nowHour = Math.floor(Date.now() / 3_600_000);
  for (let h = nowHour - 23; h <= nowHour; h++) {
    const inHour = day.filter((s) => Math.floor(Date.parse(s.at) / 3_600_000) === h);
    const ok = inHour.filter((s) => s.ok);
    hourly.push({
      hour: new Date(h * 3_600_000).toISOString(),
      avgMs: ok.length ? Math.round(ok.reduce((a, s) => a + s.ms, 0) / ok.length) : null,
      failures: inHour.length - ok.length,
    });
  }
  return {
    name,
    configured,
    last: samples.length ? samples[samples.length - 1]! : null,
    uptime24h: day.length ? Math.round((day.filter((s) => s.ok).length / day.length) * 1000) / 10 : null,
    p50ms: pct(okMs, 50),
    p95ms: pct(okMs, 95),
    hourly,
  };
}

const rowsOf = <T,>(r: unknown): T[] => (Array.isArray(r) ? (r as T[]) : ((r as { rows?: T[] }).rows ?? []));

async function userStats() {
  const db = getAdminDb();
  const [totals, signups, tokens] = await Promise.all([
    db.execute(sql`
      SELECT (SELECT count(*) FROM users)::int AS users,
             (SELECT count(*) FROM tenants)::int AS stores,
             (SELECT count(*) FROM users WHERE created_at >= date_trunc('day', now()))::int AS today,
             (SELECT count(*) FROM users WHERE created_at >= now() - interval '7 days')::int AS d7,
             (SELECT count(*) FROM users WHERE created_at >= now() - interval '30 days')::int AS d30
    `),
    db.execute(sql`
      SELECT to_char(d, 'YYYY-MM-DD') AS day, coalesce(c, 0)::int AS count
        FROM generate_series(date_trunc('day', now()) - interval '29 days', date_trunc('day', now()), interval '1 day') d
        LEFT JOIN (SELECT date_trunc('day', created_at) AS day, count(*) AS c FROM users
                    WHERE created_at >= now() - interval '31 days' GROUP BY 1) u ON u.day = d
       ORDER BY d
    `),
    db.execute(sql`
      SELECT count(*) FILTER (WHERE disabled_at IS NULL AND platform = 'android')::int AS android,
             count(*) FILTER (WHERE disabled_at IS NULL AND platform = 'ios')::int AS ios,
             count(*) FILTER (WHERE disabled_at IS NOT NULL)::int AS disabled
        FROM push_tokens
    `),
  ]);
  const t = rowsOf<{ users: number; stores: number; today: number; d7: number; d30: number }>(totals)[0]!;
  const p = rowsOf<{ android: number; ios: number; disabled: number }>(tokens)[0]!;
  return {
    totalUsers: Number(t.users),
    totalStores: Number(t.stores),
    signupsToday: Number(t.today),
    signups7d: Number(t.d7),
    signups30d: Number(t.d30),
    signupsLast30d: rowsOf<{ day: string; count: number }>(signups).map((r) => ({ day: r.day, count: Number(r.count) })),
    pushTokens: { android: Number(p.android), ios: Number(p.ios), disabled: Number(p.disabled) },
  };
}

async function aiThisMonth() {
  const db = getAdminDb();
  const r = rowsOf<{
    month: string;
    questions: number | string;
    prompt_tokens: number | string;
    cached_tokens: number | string;
    output_tokens: number | string;
    stores: number | string;
  }>(
    await db.execute(sql`
      SELECT to_char(date_trunc('month', now()), 'YYYY-MM') AS month,
             coalesce(sum(questions), 0) AS questions,
             coalesce(sum(prompt_tokens), 0) AS prompt_tokens,
             coalesce(sum(cached_tokens), 0) AS cached_tokens,
             coalesce(sum(completion_tokens + thinking_tokens), 0) AS output_tokens,
             count(*) FILTER (WHERE questions > 0) AS stores
        FROM ai_usage_monthly
       WHERE month = date_trunc('month', now())::date
    `),
  )[0]!;
  return {
    month: r.month,
    questions: Number(r.questions),
    estCostUsd: estimateCostUsd({
      promptTokens: Number(r.prompt_tokens),
      cachedTokens: Number(r.cached_tokens),
      outputTokens: Number(r.output_tokens),
    }),
    storesUsing: Number(r.stores),
  };
}

export async function listRenewals() {
  const db = getAdminDb();
  const rows = await db.select().from(itRenewals).orderBy(asc(itRenewals.renewsOn));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    category: r.category,
    renewsOn: String(r.renewsOn),
    cost: r.cost,
    notes: r.notes,
  }));
}

async function systemStats(): Promise<ItOverview["system"]> {
  let diskTotal: number | null = null;
  let diskFree: number | null = null;
  try {
    const s = await statfs("/");
    diskTotal = s.blocks * s.bsize;
    diskFree = s.bavail * s.bsize;
  } catch {
    /* not supported */
  }
  const la = os.loadavg();
  return {
    hostname: os.hostname(),
    uptimeSec: Math.round(os.uptime()),
    processUptimeSec: Math.round(process.uptime()),
    loadAvg: [la[0]!, la[1]!, la[2]!],
    cpus: os.cpus().length,
    memTotal: os.totalmem(),
    memFree: os.freemem(),
    processRss: process.memoryUsage().rss,
    diskTotal,
    diskFree,
    node: process.version,
    appVersion: process.env.APP_VERSION || process.env.GIT_SHA || null,
    env: process.env.NODE_ENV ?? "development",
  };
}

export async function getItOverview(): Promise<ItOverview> {
  const [system, probes, byHour, recent, mailOk, mailErr, pushOk, pushErr, cronRuns, users, presence, devices, ai, expiry, renewals, play, installs] =
    await Promise.all([
      systemStats(),
      Promise.all(PROBES.map(summarizeProbe)),
      readErrorsByHour(48),
      readRecentErrors(30),
      readDaily("mail.ok"),
      readDaily("mail.err"),
      readDaily("push.ok"),
      readDaily("push.err"),
      readCronRuns(CRON_JOBS.map((c) => c.path)),
      userStats(),
      getPlatformPresence(),
      getDeviceAnalytics(),
      aiThisMonth(),
      getExpiryInfo(),
      listRenewals(),
      getPlayStats(),
      listInstalls(),
    ]);
  const now = Date.now();
  return {
    generatedAt: new Date().toISOString(),
    system,
    probes,
    errors: { last24h: byHour.slice(-24).reduce((a, h) => a + h.count, 0), byHour, recent },
    delivery: { mailOk, mailErr, pushOk, pushErr },
    crons: CRON_JOBS.map((c) => {
      const last = cronRuns[c.path] ?? null;
      // Late = missed two intervals (plus a 5-min grace for the 5-min jobs).
      const late = last === null || now - Date.parse(last) > (2 * c.everyMin + 5) * 60_000;
      return { ...c, lastRunAt: last, late };
    }),
    users: { ...users, presence, devices },
    ai,
    expiry,
    config: getConfigStatus(),
    renewals,
    play,
    installs,
  };
}
