/**
 * "Today" as a calendar day on THIS device — the one helper every mobile
 * screen uses for a date-only default or bound.
 *
 * Never `new Date().toISOString().slice(0, 10)`: that is the UTC day, which is
 * yesterday between 00:00 and 02:00/03:00 in Cairo. How a date-only value is
 * then sent on the wire is each endpoint's existing contract (unchanged).
 *
 * Pure; imports nothing.
 */

/** Local calendar fields -> "YYYY-MM-DD". */
export function toLocalIsoDay(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Today on the device's calendar, "YYYY-MM-DD". */
export function localToday(now: Date = new Date()): string {
  return toLocalIsoDay(now);
}
