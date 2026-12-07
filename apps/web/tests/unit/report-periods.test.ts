import { describe, expect, it } from "vitest";
import {
  comparePeriods,
  currentPeriod,
  defaultPeriod,
  isValidPeriod,
  dayOf,
  isoWeekOf,
  mondayOfIsoWeek,
  parseDay,
  shiftPeriod,
} from "@/lib/reports/periods";

describe("report periods", () => {
  it("computes ISO week ids across year boundaries", () => {
    expect(isoWeekOf(new Date(2026, 0, 1))).toBe("2026-W01"); // Thu
    expect(isoWeekOf(new Date(2027, 0, 1))).toBe("2026-W53"); // Fri
    expect(isoWeekOf(new Date(2024, 11, 30))).toBe("2025-W01"); // Mon
    expect(isoWeekOf(new Date(2026, 11, 1))).toBe("2026-W49");
  });

  it("finds the Monday of a week the same way the API does", () => {
    const m = mondayOfIsoWeek("2026-W49")!;
    expect([m.getFullYear(), m.getMonth(), m.getDate(), m.getDay()]).toEqual([2026, 10, 30, 1]);
    expect(mondayOfIsoWeek("2026-W54")).toBeNull();
    expect(mondayOfIsoWeek("nope")).toBeNull();
  });

  it("validates ids", () => {
    expect(isValidPeriod("weekly", "2026-W53")).toBe(true);
    expect(isValidPeriod("weekly", "2025-W53")).toBe(false);
    expect(isValidPeriod("monthly", "2026-12")).toBe(true);
    expect(isValidPeriod("monthly", "2026-13")).toBe(false);
    expect(isValidPeriod("monthly", "2026-W01")).toBe(false);
  });

  it("shifts weeks and months", () => {
    expect(shiftPeriod("weekly", "2026-W01", -1)).toBe("2025-W52");
    expect(shiftPeriod("weekly", "2026-W53", 1)).toBe("2027-W01");
    expect(shiftPeriod("monthly", "2026-01", -1)).toBe("2025-12");
    expect(shiftPeriod("monthly", "2026-12", 1)).toBe("2027-01");
    expect(shiftPeriod("monthly", "bad", 1)).toBeNull();
  });

  it("defaults to the last closed period", () => {
    const now = new Date(2026, 11, 1); // Tue 1 Dec 2026
    expect(defaultPeriod("weekly", now)).toBe("2026-W48");
    expect(defaultPeriod("monthly", now)).toBe("2026-11");
    expect(currentPeriod("weekly", now)).toBe("2026-W49");
    expect(currentPeriod("monthly", now)).toBe("2026-12");
    expect(comparePeriods("2026-W48", "2026-W49")).toBe(-1);
  });

  it("handles daily ids (the report.daily notification link)", () => {
    expect(isValidPeriod("daily", "2026-12-06")).toBe(true);
    expect(isValidPeriod("daily", "2026-02-30")).toBe(false);
    expect(isValidPeriod("daily", "2026-13-01")).toBe(false);
    expect(isValidPeriod("daily", "2026-12")).toBe(false);
    expect(isValidPeriod("daily", "2026-W49")).toBe(false);
    const d = parseDay("2026-03-01")!;
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()]).toEqual([2026, 2, 1, 0]);
    expect(dayOf(new Date(2026, 0, 5))).toBe("2026-01-05");
    expect(shiftPeriod("daily", "2026-03-01", -1)).toBe("2026-02-28");
    expect(shiftPeriod("daily", "2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftPeriod("daily", "nope", 1)).toBeNull();
    const now = new Date(2026, 11, 1, 21, 0); // the cron's 21:00 tick
    expect(defaultPeriod("daily", now)).toBe("2026-11-30");
    expect(currentPeriod("daily", now)).toBe("2026-12-01");
    expect(comparePeriods("2026-11-30", "2026-12-01")).toBe(-1);
  });
});
