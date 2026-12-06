// Pure validation rules for the team / payroll / attendance / leave / task
// forms on the web (input-validation pass). Limits mirror the server zod
// schemas named next to each constant; numbers go through the shared
// @matgary/domain parser via lib/forms/number-field.

import { parseNumberField, type NumberFieldSpec } from "@/lib/forms/number-field";
import { digitCodeTyping } from "@/lib/forms/codes";
import { isDateOnly, isMonthOnly, isRangeInverted } from "@/lib/forms/dates";
import { phoneIssue } from "@/lib/forms/phone";
import type { ValidationIssue } from "@/lib/forms/messages";

export type Issues<K extends string> = Partial<Record<K, ValidationIssue>>;

export function hasIssues(issues: Record<string, unknown>): boolean {
  return Object.values(issues).some(Boolean);
}

function num(raw: string, spec: NumberFieldSpec): { value: number | null | undefined; issue?: ValidationIssue } {
  const r = parseNumberField(raw, spec);
  if (r.ok) return { value: r.value };
  return { value: undefined, issue: { code: r.error, min: r.min, max: r.max, decimals: r.decimals } };
}

function textMax(v: string, max: number): ValidationIssue | undefined {
  return v.trim().length > max ? { code: "TOO_LONG", max } : undefined;
}

// ---- Employee (POST /api/team, PATCH /api/team/[userId]) -------------------

export const EMPLOYEE_LIMITS = {
  displayName: 80, // displayName min1 max80
  username: 40, // username min2 max40 (+ charset enforced in lib/repo/team.ts)
  password: 128, // password min8 max128
  phone: 40,
  nationalId: 40,
  address: 255,
} as const;

export const USERNAME_RE = /^[a-z0-9._-]{2,40}$/;

/** National ID while typing: Arabic/Persian digits folded (not deleted),
 *  other characters dropped, 14 digits max. No checksum (owner decision). */
export function nationalIdTyping(raw: string): string {
  return digitCodeTyping(raw, 14);
}

export type EmployeeField = "displayName" | "username" | "password" | "phone" | "nationalId" | "address";

export function employeeIssues(v: {
  isEdit: boolean;
  displayName: string;
  username: string;
  password: string;
  phone: string;
  nationalId: string;
  address: string;
}): Issues<EmployeeField> {
  const out: Issues<EmployeeField> = {};
  if (!v.displayName.trim()) out.displayName = { code: "REQUIRED" };
  else out.displayName = textMax(v.displayName, EMPLOYEE_LIMITS.displayName);
  if (!v.isEdit) {
    const u = v.username.trim();
    if (!u) out.username = { code: "REQUIRED" };
    else if (u.length < 2) out.username = { code: "TOO_SHORT", min: 2 };
    else if (u.length > EMPLOYEE_LIMITS.username) out.username = { code: "TOO_LONG", max: EMPLOYEE_LIMITS.username };
    else if (!USERNAME_RE.test(u)) out.username = { code: "INVALID_FORMAT" };
    if (!v.password) out.password = { code: "REQUIRED" };
    else if (v.password.length < 8) out.password = { code: "TOO_SHORT", min: 8 };
    else if (v.password.length > EMPLOYEE_LIMITS.password) out.password = { code: "TOO_LONG", max: EMPLOYEE_LIMITS.password };
  }
  const p = phoneIssue(v.phone, { required: true });
  if (p) out.phone = { code: p };
  if (!v.nationalId.trim()) out.nationalId = { code: "REQUIRED" };
  else out.nationalId = textMax(v.nationalId, EMPLOYEE_LIMITS.nationalId);
  if (!v.address.trim()) out.address = { code: "REQUIRED" };
  else out.address = textMax(v.address, EMPLOYEE_LIMITS.address);
  return out;
}

// ---- Compensation (POST /api/team/[userId]/compensation) --------------------

export type PayType = "fixed" | "hourly" | "hybrid";

export const SALARY_SPEC: NumberFieldSpec = { kind: "money", optional: true };
export const HOURLY_SPEC: NumberFieldSpec = { kind: "money", optional: true };
/** numeric(6,2): ≤ 9999.99; undefined rule 19 (integer vs decimal) — the DB
 *  allows 2 dp so the field does too. */
export const STD_HOURS_SPEC: NumberFieldSpec = { kind: "decimal", decimals: 2, max: 9999.99, optional: true };
/** Server: commissionRate 0–100 with up to 3 decimals. */
export const COMMISSION_SPEC: NumberFieldSpec = { kind: "decimal", decimals: 3, min: 0, max: 100 };

export type CompensationField = "baseSalary" | "hourlyRate" | "standardHours" | "commissionRate" | "effectiveFrom";

export interface CompensationValues {
  baseSalaryMonthly: number | null;
  hourlyRate: number | null;
  standardMonthlyHours: number | null;
  commissionRate: number;
}

export function compensationIssues(v: {
  payType: PayType;
  baseSalary: string;
  hourlyRate: string;
  standardHours: string;
  commissionEnabled: boolean;
  commissionRate: string;
  effectiveFrom: string;
}): { issues: Issues<CompensationField>; values: CompensationValues | null } {
  const issues: Issues<CompensationField> = {};
  const needBase = v.payType === "fixed" || v.payType === "hybrid";
  const needHourly = v.payType === "hourly" || v.payType === "hybrid";
  const base = needBase ? num(v.baseSalary, SALARY_SPEC) : { value: null };
  const hourly = needHourly ? num(v.hourlyRate, HOURLY_SPEC) : { value: null };
  const hours = v.payType === "hybrid" ? num(v.standardHours, STD_HOURS_SPEC) : { value: null };
  // Server superRefine: the pay type's amount(s) must be > 0.
  if (base.issue) issues.baseSalary = base.issue;
  else if (needBase && !(base.value && base.value > 0)) issues.baseSalary = base.value === null ? { code: "REQUIRED" } : { code: "TOO_SMALL", min: 0.01 };
  if (hourly.issue) issues.hourlyRate = hourly.issue;
  else if (needHourly && !(hourly.value && hourly.value > 0)) issues.hourlyRate = hourly.value === null ? { code: "REQUIRED" } : { code: "TOO_SMALL", min: 0.01 };
  if (hours.issue) issues.standardHours = hours.issue;
  let commission = 0;
  if (v.commissionEnabled) {
    const c = num(v.commissionRate, COMMISSION_SPEC);
    if (c.issue) issues.commissionRate = c.issue;
    else commission = c.value ?? 0;
  }
  if (!isDateOnly(v.effectiveFrom)) issues.effectiveFrom = { code: v.effectiveFrom ? "INVALID_DATE" : "REQUIRED" };
  if (hasIssues(issues)) return { issues, values: null };
  return {
    issues,
    values: {
      baseSalaryMonthly: base.value ?? null,
      hourlyRate: hourly.value ?? null,
      standardMonthlyHours: hours.value ?? null,
      commissionRate: commission,
    },
  };
}

// ---- Payroll adjustment (POST /api/payroll/adjustments) ---------------------

/** The web form picks the sign from `kind` (bonus → +|x|, deduction → −|x|,
 *  unchanged), so the typed amount is a positive magnitude: a typed minus
 *  used to be dropped silently by Math.abs; now it is an inline error.
 *  Whether the server should tie sign to kind is undefined rule 10. */
export const ADJUSTMENT_SPEC: NumberFieldSpec = { kind: "money", min: 0.01 };
export const ADJUSTMENT_REASON_MAX = 500;

export function adjustmentIssues(v: { amount: string; reason: string }): {
  issues: Issues<"amount" | "reason">;
  amount: number | null;
} {
  const issues: Issues<"amount" | "reason"> = {};
  const a = num(v.amount, ADJUSTMENT_SPEC);
  if (a.issue) issues.amount = a.issue;
  issues.reason = textMax(v.reason, ADJUSTMENT_REASON_MAX);
  return { issues, amount: hasIssues(issues) ? null : (a.value ?? null) };
}

/** Payroll month picker: a real YYYY-MM. */
export function isPayrollMonth(m: string): boolean {
  return isMonthOnly(m);
}

// ---- Attendance settings (PUT /api/attendance/settings, POST locations) -----

/** workHoursPerDay positive max 24 → smallest typed value is 0.01. */
export const WORK_HOURS_SPEC: NumberFieldSpec = { kind: "decimal", decimals: 2, min: 0.01, max: 24 };
export const OT_MULTIPLIER_SPEC: NumberFieldSpec = { kind: "decimal", decimals: 2, min: 1, max: 5 };
export const GRACE_MINUTES_SPEC: NumberFieldSpec = { kind: "integer", min: 0, max: 120 };
export const GEOFENCE_RADIUS_SPEC: NumberFieldSpec = { kind: "integer", min: 10, max: 2000 };
export const LOCATION_NAME_MAX = 80;
export const MAP_URL_MAX = 500;
export const ATTENDANCE_NOTE_MAX = 500;

export function attendanceSettingsIssues(v: { workHours: string; overtime: string; grace: string }): {
  issues: Issues<"workHours" | "overtime" | "grace">;
  values: { workHoursPerDay: number; overtimeMultiplier: number; graceMinutesLate: number } | null;
} {
  const w = num(v.workHours, WORK_HOURS_SPEC);
  const o = num(v.overtime, OT_MULTIPLIER_SPEC);
  const g = num(v.grace, GRACE_MINUTES_SPEC);
  const issues = { workHours: w.issue, overtime: o.issue, grace: g.issue };
  if (hasIssues(issues)) return { issues, values: null };
  return {
    issues: {},
    values: { workHoursPerDay: w.value as number, overtimeMultiplier: o.value as number, graceMinutesLate: g.value as number },
  };
}

// ---- Leave (POST /api/leave-requests) ---------------------------------------

export const LEAVE_REASON_MAX = 500;
export const LEAVE_NOTE_MAX = 500;

export function leaveIssues(v: { startDate: string; endDate: string; reason: string }): Issues<"startDate" | "endDate" | "reason" | "range"> {
  const out: Issues<"startDate" | "endDate" | "reason" | "range"> = {};
  if (!isDateOnly(v.startDate)) out.startDate = { code: v.startDate ? "INVALID_DATE" : "REQUIRED" };
  if (!isDateOnly(v.endDate)) out.endDate = { code: v.endDate ? "INVALID_DATE" : "REQUIRED" };
  if (!out.startDate && !out.endDate && isRangeInverted(v.startDate, v.endDate)) out.range = { code: "DATE_RANGE" };
  out.reason = textMax(v.reason, LEAVE_REASON_MAX);
  return out;
}

// ---- Tasks (POST/PATCH /api/tasks) ------------------------------------------

export const TASK_TITLE_MAX = 200;
export const TASK_DESCRIPTION_MAX = 2000;

export function taskIssues(v: { title: string; description: string }): Issues<"title" | "description"> {
  return {
    title: v.title.trim() ? textMax(v.title, TASK_TITLE_MAX) : { code: "REQUIRED" },
    description: textMax(v.description, TASK_DESCRIPTION_MAX),
  };
}
