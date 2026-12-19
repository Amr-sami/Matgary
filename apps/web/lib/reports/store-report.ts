import { shiftStartFor, type DayTimes } from "@/lib/attendance/day-times";
import { sql } from "drizzle-orm";

import { db, withTenant } from "@/lib/db";
import { loadInsightsOverview } from "@/lib/repo/insights";
import { hasKeptSql, netTotalSql } from "@/lib/repo/sale-net";

/**
 * Everything the emailed store report (daily / weekly / monthly PDF) shows,
 * computed from the database. Numbers only — the AI paragraph is written
 * from this object afterwards (lib/reports/ai-summary.ts), never the reverse.
 *
 * Periods are local calendar days in the tenant's timezone:
 *   daily   → today (sent in the evening, covers the day so far)
 *   weekly  → the 7 days ending yesterday
 *   monthly → the previous calendar month
 */

export type ReportPeriod = "daily" | "weekly" | "monthly";

export interface AttendanceDayRow {
  name: string;
  firstIn: string | null; // HH:MM local
  lastOut: string | null;
  shiftStart: string | null;
  lateMinutes: number;
  status: "on_time" | "late" | "absent" | "leave" | "no_schedule";
}

export interface AttendanceSummaryRow {
  name: string;
  daysPresent: number;
  daysLate: number;
  lateMinutes: number;
  daysAbsent: number;
  daysLeave: number;
}

export interface StoreReport {
  period: ReportPeriod;
  storeName: string;
  tz: string;
  fromDate: string; // YYYY-MM-DD local
  toDate: string;
  generatedAt: string; // local "YYYY-MM-DD HH:MM"
  sales: {
    revenue: number;
    invoices: number;
    itemsSold: number;
    costOfGoods: number;
    grossProfit: number;
    expenses: number;
    netProfit: number;
    discounts: number;
    returns: number;
    previousRevenue: number;
    changePct: number | null;
  };
  byMethod: Array<{ method: string; amount: number }>;
  topProducts: Array<{ name: string; qty: number; revenue: number }>;
  days: Array<{ date: string; revenue: number; count: number }>;
  lowStock: { outOfStock: number; low: number; items: Array<{ name: string; qty: number; threshold: number }> };
  deferred: { count: number; outstanding: number };
  attendanceDaily: AttendanceDayRow[];
  attendanceSummary: AttendanceSummaryRow[];
}

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => (Array.isArray(r) ? (r as Row[]) : ((r as { rows?: Row[] })?.rows ?? []));
const num = (v: unknown) => (v == null ? 0 : Number(v));

/** The local date range for a period, given the tenant's "now". */
export async function periodRange(
  tz: string,
  period: ReportPeriod,
): Promise<{ fromDate: string; toDate: string; today: string; nowHHMM: string }> {
  const r = rowsOf(
    await db.execute(sql`
      with n as (select (now() at time zone ${tz}) as t)
      select to_char(t::date, 'YYYY-MM-DD') as today,
             to_char(t, 'HH24:MI') as hhmm,
             to_char(t::date - 7, 'YYYY-MM-DD') as w_from,
             to_char(t::date - 1, 'YYYY-MM-DD') as w_to,
             to_char(date_trunc('month', t)::date - interval '1 month', 'YYYY-MM-DD') as m_from,
             to_char(date_trunc('month', t)::date - 1, 'YYYY-MM-DD') as m_to
      from n`),
  )[0];
  const today = String(r.today);
  if (period === "daily") return { fromDate: today, toDate: today, today, nowHHMM: String(r.hhmm) };
  if (period === "weekly") return { fromDate: String(r.w_from), toDate: String(r.w_to), today, nowHHMM: String(r.hhmm) };
  return { fromDate: String(r.m_from), toDate: String(r.m_to), today, nowHHMM: String(r.hhmm) };
}

const hhmmToMin = (s: string) => {
  const [h, m] = s.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};

export async function buildStoreReport(
  tenantId: string,
  period: ReportPeriod,
  range?: { fromDate: string; toDate: string },
): Promise<StoreReport> {
  const [tenant] = rowsOf(
    await withTenant(tenantId, (tx) => tx.execute(sql`select name, timezone from tenants where id = ${tenantId}`)),
  );
  const tz = String(tenant?.timezone ?? "Africa/Cairo");
  const storeName = String(tenant?.name ?? "");
  const pr = await periodRange(tz, period);
  const fromDate = range?.fromDate ?? pr.fromDate;
  const toDate = range?.toDate ?? pr.toDate;

  // Exact UTC instants of the local window [fromDate 00:00, toDate+1 00:00).
  const [w] = rowsOf(
    await db.execute(sql`
      select (${fromDate}::date::timestamp at time zone ${tz}) as from_ts,
             ((${toDate}::date + 1)::timestamp at time zone ${tz}) - interval '1 millisecond' as to_ts,
             to_char(now() at time zone ${tz}, 'YYYY-MM-DD HH24:MI') as generated`),
  );
  const from = new Date(String(w.from_ts));
  const to = new Date(String(w.to_ts));

  const ov = await loadInsightsOverview(tenantId, { from, to }, null);
  const m = ov.metrics;

  const fromIso = from.toISOString();
  const toIso = to.toISOString();
  const data = await withTenant(tenantId, async (tx) => {
    const methods = rowsOf(
      await tx.execute(sql`
        select coalesce(payment_method, 'cash') as method,
               sum(total_price::numeric) as amount,
               count(distinct coalesce(invoice_id, id::text)) as invoices,
               sum(quantity_sold) as qty
        from sales
        where tenant_id = ${tenantId} and sale_date >= ${fromIso}::timestamptz and sale_date <= ${toIso}::timestamptz
        group by 1 order by 2 desc`),
    );
    const low = rowsOf(
      await tx.execute(sql`
        select name, quantity, low_stock_threshold
        from products
        where tenant_id = ${tenantId} and archived_at is null and quantity <= low_stock_threshold
        order by quantity asc, name asc
        limit 15`),
    );
    const [lowCounts] = rowsOf(
      await tx.execute(sql`
        select count(*) filter (where quantity <= 0) as out_of_stock,
               count(*) filter (where quantity > 0 and quantity <= low_stock_threshold) as low
        from products where tenant_id = ${tenantId} and archived_at is null`),
    );
    const [deferred] = rowsOf(
      await tx.execute(sql`
        select count(distinct coalesce(invoice_id, id::text)) as n,
               coalesce(sum(greatest(${netTotalSql()} - coalesce(amount_paid::numeric, 0), 0)), 0) as outstanding
        from sales
        where tenant_id = ${tenantId} and payment_method = 'deferred' and is_paid = false and ${hasKeptSql()}`),
    );
    const members = rowsOf(
      await tx.execute(sql`
        select m.user_id, coalesce(nullif(m.display_name, ''), u.name, u.email) as name, m.role,
               s.shift_start::text as shift_start, s.work_days, s.grace_minutes, s.enabled, s.day_times
        from tenant_members m
        join users u on u.id = m.user_id
        left join employee_schedules s on s.tenant_id = m.tenant_id and s.user_id = m.user_id
        where m.tenant_id = ${tenantId} and m.role <> 'owner'`),
    );
    const [settings] = rowsOf(
      await tx.execute(sql`select grace_minutes_late from attendance_settings where tenant_id = ${tenantId}`),
    );
    const events = rowsOf(
      await tx.execute(sql`
        select employee_id,
               to_char((occurred_at at time zone ${tz})::date, 'YYYY-MM-DD') as d,
               to_char(min(occurred_at) filter (where type = 'check_in') at time zone ${tz}, 'HH24:MI') as first_in,
               to_char(max(occurred_at) filter (where type = 'check_out') at time zone ${tz}, 'HH24:MI') as last_out
        from attendance_events
        where tenant_id = ${tenantId} and occurred_at >= ${fromIso}::timestamptz and occurred_at <= ${toIso}::timestamptz
        group by 1, 2`),
    );
    const leaves = rowsOf(
      await tx.execute(sql`
        select user_id,
               to_char((start_date at time zone ${tz})::date, 'YYYY-MM-DD') as s,
               to_char((end_date at time zone ${tz})::date, 'YYYY-MM-DD') as e
        from leave_requests
        where tenant_id = ${tenantId} and status = 'approved' and start_date <= ${toIso}::timestamptz and end_date >= ${fromIso}::timestamptz`),
    );
    return { methods, low, lowCounts, deferred, members, settings, events, leaves };
  });

  // Local dates in the window, with JS day-of-week (0=Sun) for schedule masks.
  const dayList = rowsOf(
    await db.execute(sql`
      select to_char(d, 'YYYY-MM-DD') as d, extract(dow from d)::int as dow
      from generate_series(${fromDate}::date, ${toDate}::date, interval '1 day') d`),
  ).map((r) => ({ date: String(r.d), dow: Number(r.dow) }));

  const defaultGrace = num(data.settings?.grace_minutes_late);
  const ev = new Map<string, { firstIn: string | null; lastOut: string | null }>();
  for (const e of data.events) ev.set(`${e.employee_id}|${e.d}`, { firstIn: (e.first_in as string) ?? null, lastOut: (e.last_out as string) ?? null });
  const onLeave = (userId: string, d: string) =>
    data.leaves.some((l) => l.user_id === userId && String(l.s) <= d && d <= String(l.e));

  const attendanceDaily: AttendanceDayRow[] = [];
  const summary = new Map<string, AttendanceSummaryRow>();
  for (const mem of data.members) {
    const userId = String(mem.user_id);
    const name = String(mem.name ?? "");
    const scheduled = Boolean(mem.enabled) && mem.shift_start != null;
    const dayTimes = (mem.day_times ?? null) as DayTimes | null;
    const grace = num(mem.grace_minutes) === -1 || mem.grace_minutes == null ? defaultGrace : num(mem.grace_minutes);
    const s: AttendanceSummaryRow = { name, daysPresent: 0, daysLate: 0, lateMinutes: 0, daysAbsent: 0, daysLeave: 0 };
    for (const day of dayList) {
      const e = ev.get(`${userId}|${day.date}`);
      const works = scheduled && ((num(mem.work_days) & (1 << day.dow)) !== 0);
      const dayStart = scheduled ? shiftStartFor(day.dow, String(mem.shift_start), dayTimes) : null;
      const startMin = dayStart != null ? hhmmToMin(dayStart) : null;
      let status: AttendanceDayRow["status"] = "no_schedule";
      let late = 0;
      if (onLeave(userId, day.date)) status = "leave";
      else if (e?.firstIn) {
        status = "on_time";
        if (startMin != null && works) {
          late = Math.max(0, hhmmToMin(e.firstIn) - (startMin + grace));
          if (late > 0) status = "late";
        }
      } else if (works) {
        // Today only counts as absent once the shift (plus grace) has started.
        const started = day.date < pr.today || (day.date === pr.today && startMin != null && hhmmToMin(pr.nowHHMM) > startMin + grace);
        status = started ? "absent" : "no_schedule";
      }
      if (status === "on_time" || status === "late") s.daysPresent += 1;
      if (status === "late") {
        s.daysLate += 1;
        s.lateMinutes += late;
      }
      if (status === "absent") s.daysAbsent += 1;
      if (status === "leave") s.daysLeave += 1;
      if (period === "daily" && (e?.firstIn || status !== "no_schedule")) {
        attendanceDaily.push({
          name,
          firstIn: e?.firstIn ?? null,
          lastOut: e?.lastOut ?? null,
          shiftStart: dayStart != null ? dayStart.slice(0, 5) : null,
          lateMinutes: late,
          status,
        });
      }
    }
    if (s.daysPresent + s.daysAbsent + s.daysLeave > 0) summary.set(userId, s);
  }

  const invoices = data.methods.reduce((a, r) => a + num(r.invoices), 0);
  const itemsSold = data.methods.reduce((a, r) => a + num(r.qty), 0);

  return {
    period,
    storeName,
    tz,
    fromDate,
    toDate,
    generatedAt: String(w.generated),
    sales: {
      revenue: m.totalRevenue,
      invoices,
      itemsSold,
      costOfGoods: m.totalCostOfGoods,
      grossProfit: m.grossProfit,
      expenses: m.totalExpenses,
      netProfit: m.netProfit,
      discounts: m.totalDiscounts,
      returns: m.totalReturns,
      previousRevenue: m.lastRevenue,
      changePct: m.lastRevenue > 0 ? Math.round(((m.currentRevenue - m.lastRevenue) / m.lastRevenue) * 1000) / 10 : null,
    },
    byMethod: data.methods.map((r) => ({ method: String(r.method), amount: num(r.amount) })),
    topProducts: ov.topProducts.slice(0, 8).map((p) => ({ name: p.name, qty: p.qty, revenue: p.revenue })),
    days: period === "daily" ? [] : ov.trendData.map((d) => ({ date: d.date, revenue: d.revenue, count: d.count })),
    lowStock: {
      outOfStock: num(data.lowCounts?.out_of_stock),
      low: num(data.lowCounts?.low),
      items: data.low.map((r) => ({ name: String(r.name), qty: num(r.quantity), threshold: num(r.low_stock_threshold) })),
    },
    deferred: { count: num(data.deferred?.n), outstanding: num(data.deferred?.outstanding) },
    attendanceDaily,
    attendanceSummary: [...summary.values()],
  };
}
