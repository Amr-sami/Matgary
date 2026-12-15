import { NextResponse } from "next/server";
import { requireTenant } from "@/lib/api/auth-helpers";
import { listAttendanceEvents } from "@/lib/repo/attendance-events";

const TZ = "Africa/Cairo";

/** UTC instant of today's 00:00 in `tz` (the server itself runs in UTC). */
function startOfLocalDay(now: Date, tz: string): Date {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  const offsetMs = asUtc - Math.floor(now.getTime() / 1000) * 1000;
  return new Date(Date.UTC(+parts.year, +parts.month - 1, +parts.day) - offsetMs);
}

/**
 * The caller's last attendance event, which decides whether the button says
 * check-in or check-out. An open check-in from the last 24 h is returned even
 * across midnight (a night shift can still check out); a closed one only when
 * it happened today in store time — the old UTC day split the Egyptian day
 * at 02:00.
 */
export async function GET() {
  const r = await requireTenant();
  if (!r.ok) return r.response;

  const now = new Date();
  const events = await listAttendanceEvents(r.ctx.tenantId, {
    employeeId: r.ctx.userId,
    fromDate: new Date(now.getTime() - 24 * 3600_000),
    toDate: new Date(now.getTime() + 60_000),
  });
  const last = events[events.length - 1] ?? null;
  if (!last) return NextResponse.json({ last: null });
  const at = new Date(last.occurredAt);
  const today = at >= startOfLocalDay(now, TZ);
  return NextResponse.json({ last: last.type === "check_in" || today ? last : null });
}
