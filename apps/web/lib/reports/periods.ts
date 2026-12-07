// Period ids for the scheduled roll-up reports (/reports/daily, /reports/weekly,
// /reports/monthly).
//
// The ids are exactly what the report notifications carry in their link
// (app/api/cron/reports-tick → `/reports/daily?period=YYYY-MM-DD`,
// `/reports/weekly?period=YYYY-Www`, `/reports/monthly?period=YYYY-MM`) and
// what api/reports/{daily,weekly,monthly}
// parse. Pure + local-time, same as the API routes, so a period id means the
// same window on both sides. Unit-tested in tests/unit/report-periods.test.ts.

export type ReportKind = "daily" | "weekly" | "monthly";

const WEEK_RE = /^(\d{4})-W(\d{2})$/;
const MONTH_RE = /^(\d{4})-(\d{2})$/;
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Local calendar day id ("2026-12-06") of `d`. */
export function dayOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Local midnight of a day id, or null when malformed / not a real date
 *  ("2026-02-30" is rejected rather than rolling into March). */
export function parseDay(period: string): Date | null {
  const m = DAY_RE.exec(period.trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return dayOf(d) === period.trim() ? d : null;
}

/** ISO 8601 week id ("2026-W07") of the week containing `d`. */
export function isoWeekOf(d: Date): string {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = x.getDay() || 7; // Sun → 7
  x.setDate(x.getDate() + 4 - dow); // Thursday of this week decides the year
  const year = x.getFullYear();
  const jan1 = new Date(year, 0, 1);
  const week = Math.ceil(((x.getTime() - jan1.getTime()) / 86400000 + 1) / 7);
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/** Monday 00:00 (local) of an ISO week id, or null when malformed. */
export function mondayOfIsoWeek(period: string): Date | null {
  const m = WEEK_RE.exec(period.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const week = Number(m[2]);
  if (week < 1 || week > 53) return null;
  const jan4 = new Date(year, 0, 4);
  const jan4Dow = jan4.getDay() || 7;
  const monday = new Date(year, 0, 4 - (jan4Dow - 1) + (week - 1) * 7);
  return monday;
}

export function monthOf(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function isValidPeriod(kind: ReportKind, period: string): boolean {
  if (kind === "daily") return parseDay(period) !== null;
  if (kind === "weekly") {
    const monday = mondayOfIsoWeek(period);
    // Reject W53 in a 52-week year: it would silently mean W01 of the next.
    return monday !== null && isoWeekOf(monday) === period.trim();
  }
  const m = MONTH_RE.exec(period.trim());
  return !!m && Number(m[2]) >= 1 && Number(m[2]) <= 12;
}

/** Shift a period id by `delta` days / weeks / months. Null when malformed. */
export function shiftPeriod(kind: ReportKind, period: string, delta: number): string | null {
  if (kind === "daily") {
    const d = parseDay(period);
    if (!d) return null;
    d.setDate(d.getDate() + delta);
    return dayOf(d);
  }
  if (kind === "weekly") {
    const monday = mondayOfIsoWeek(period);
    if (!monday) return null;
    monday.setDate(monday.getDate() + delta * 7);
    return isoWeekOf(monday);
  }
  const m = MONTH_RE.exec(period.trim());
  if (!m) return null;
  return monthOf(new Date(Number(m[1]), Number(m[2]) - 1 + delta, 1));
}

/** The period the report crons send: the last CLOSED day / week / month. */
export function defaultPeriod(kind: ReportKind, now: Date = new Date()): string {
  if (kind === "daily") {
    return dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  }
  return kind === "weekly"
    ? (shiftPeriod("weekly", isoWeekOf(now), -1) as string)
    : monthOf(new Date(now.getFullYear(), now.getMonth() - 1, 1));
}

/** The running (not yet closed) period — the newest one worth navigating to. */
export function currentPeriod(kind: ReportKind, now: Date = new Date()): string {
  if (kind === "daily") return dayOf(now);
  return kind === "weekly" ? isoWeekOf(now) : monthOf(now);
}

/** Lexical compare works for both id shapes (zero-padded, year first). */
export function comparePeriods(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
