import { z } from "zod";

export type DayTimes = Record<string, { start: string; end: string }>;

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Body schema for `dayTimes`: weekday "0".."6" → HH:MM start/end. */
export const dayTimesSchema = z
  // A string key, not z.enum: an enum-keyed record demands all seven days.
  .record(
    z.string().regex(/^[0-6]$/),
    z.object({ start: z.string().regex(HHMM), end: z.string().regex(HHMM) }),
  )
  .optional();

/** The shift start ("HH:MM[:SS]") that applies on weekday `dow` (0 = Sun). */
export function shiftStartFor(
  dow: number,
  defaultStart: string,
  dayTimes: DayTimes | null | undefined,
): string {
  return dayTimes?.[String(dow)]?.start ?? defaultStart;
}
