// Date-only helpers for web forms.
//
// "Today" is the device's LOCAL calendar day. `new Date().toISOString()
// .slice(0, 10)` is the UTC day and is yesterday between 00:00 and 02:00/03:00
// in Cairo. How a date-only value is sent on the wire is unchanged (undefined
// rule 18 is the owner's).

const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** YYYY-MM-DD of `d` in the device's local time zone. */
export function localDateString(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${String(y).padStart(4, "0")}-${m}-${day}`;
}

/** Today's local calendar day as YYYY-MM-DD. */
export function localToday(now: Date = new Date()): string {
  return localDateString(now);
}

/** YYYY-MM for the local month (month inputs). */
export function localMonth(now: Date = new Date()): string {
  return localDateString(now).slice(0, 7);
}

/** A real calendar day in YYYY-MM-DD (rejects 2026-02-30, 2026-13-01). */
export function isDateOnly(s: string | null | undefined): boolean {
  if (!s) return false;
  const m = YMD_RE.exec(s);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1) return false;
  const dim = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return d <= dim;
}

/** A real month in YYYY-MM. */
export function isMonthOnly(s: string | null | undefined): boolean {
  if (!s || !/^\d{4}-\d{2}$/.test(s)) return false;
  const mo = Number(s.slice(5, 7));
  return mo >= 1 && mo <= 12;
}

/** True when both are set and from is after to (date-only or datetime-local
 *  strings compare lexically). Either side empty → not inverted. */
export function isRangeInverted(from: string | null | undefined, to: string | null | undefined): boolean {
  if (!from || !to) return false;
  return from > to;
}
