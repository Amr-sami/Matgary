// Input-validation pass, web — team / payroll / attendance / leave / tasks
// and collections settings forms (inventory sections 8 and 9).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import en from "@matgary/i18n/en";
import ar from "@matgary/i18n/ar";
import {
  ADJUSTMENT_SPEC,
  COMMISSION_SPEC,
  EMPLOYEE_LIMITS,
  STD_HOURS_SPEC,
  adjustmentIssues,
  attendanceSettingsIssues,
  compensationIssues,
  employeeIssues,
  isPayrollMonth,
  leaveIssues,
  nationalIdTyping,
  taskIssues,
} from "@/components/team/form-rules";
import { parseNumberField, numberInputAttrs } from "@/lib/forms/number-field";
import { validationText } from "@/lib/forms/messages";
import { apiErrorMessage, apiFieldErrors } from "@/lib/forms/api-error";
import { createSubmitLock } from "@/lib/forms/submit-lock";
import { staleMinutesFrom } from "@/components/collections/CollectionSwitchesCard";
import { emptyAccountDraft, validateAccountDraft } from "@/components/collections/rules";
import { errorCopy } from "@/components/collections/copy";
import { CollectionsApiError } from "@/lib/api/collections";
import { serverMessageOf } from "@/components/collections/copy";

const read = (p: string) => readFileSync(path.resolve(__dirname, "../..", p), "utf8");

const okEmployee = {
  isEdit: false,
  displayName: "Mona",
  username: "mona.s",
  password: "secret123",
  phone: "01001234567",
  nationalId: "29801011234567",
  address: "Cairo",
};

describe("employee form", () => {
  it("accepts a valid member (Arabic-Indic phone digits too)", () => {
    expect(Object.values(employeeIssues(okEmployee)).filter(Boolean)).toEqual([]);
    expect(Object.values(employeeIssues({ ...okEmployee, phone: "٠١٠٠١٢٣٤٥٦٧" })).filter(Boolean)).toEqual([]);
  });
  it("invalid phone is an inline error (the server would silently store null)", () => {
    expect(employeeIssues({ ...okEmployee, phone: "0100123" }).phone).toEqual({ code: "INVALID_PHONE" });
    expect(employeeIssues({ ...okEmployee, phone: "0223456789" }).phone).toEqual({ code: "INVALID_PHONE" });
  });
  it("username charset / length, password length, overlong text", () => {
    expect(employeeIssues({ ...okEmployee, username: "a" }).username).toEqual({ code: "TOO_SHORT", min: 2 });
    expect(employeeIssues({ ...okEmployee, username: "Mona!" }).username).toEqual({ code: "INVALID_FORMAT" });
    expect(employeeIssues({ ...okEmployee, username: "a".repeat(41) }).username).toEqual({ code: "TOO_LONG", max: 40 });
    expect(employeeIssues({ ...okEmployee, password: "short" }).password).toEqual({ code: "TOO_SHORT", min: 8 });
    expect(employeeIssues({ ...okEmployee, displayName: "x".repeat(81) }).displayName).toEqual({ code: "TOO_LONG", max: 80 });
    expect(employeeIssues({ ...okEmployee, address: "x".repeat(256) }).address).toEqual({ code: "TOO_LONG", max: 255 });
    expect(employeeIssues({ ...okEmployee, displayName: "   " }).displayName).toEqual({ code: "REQUIRED" });
    // Edit mode does not re-check credentials.
    expect(employeeIssues({ ...okEmployee, isEdit: true, username: "", password: "" }).username).toBeUndefined();
  });
  it("national ID folds Arabic / Persian digits instead of deleting them (no checksum)", () => {
    expect(nationalIdTyping("٢٩٨٠١٠١١٢٣٤٥٦٧")).toBe("29801011234567");
    expect(nationalIdTyping("۲۹۸-۰۱")).toBe("29801");
    expect(nationalIdTyping("1".repeat(20))).toHaveLength(14);
  });
  it("the form wires maxLength to the server limits", () => {
    const src = read("components/settings/EmployeeFormModal.tsx");
    for (const k of ["displayName", "username", "password", "phone", "address"]) {
      expect(src).toContain(`maxLength={EMPLOYEE_LIMITS.${k}}`);
    }
    expect(EMPLOYEE_LIMITS).toMatchObject({ displayName: 80, username: 40, address: 255 });
    expect(src).not.toMatch(/replace\(\/\[\^0-9\]\/g/);
  });
});

describe("compensation form", () => {
  const base = {
    payType: "fixed" as const,
    baseSalary: "٥٠٠٠",
    hourlyRate: "",
    standardHours: "",
    commissionEnabled: false,
    commissionRate: "",
    effectiveFrom: "2026-12-07",
  };
  it("parses Arabic digits / ٫ / decimal comma; no Number('') → 0", () => {
    expect(compensationIssues(base).values?.baseSalaryMonthly).toBe(5000);
    expect(compensationIssues({ ...base, baseSalary: "5000٫50" }).values?.baseSalaryMonthly).toBe(5000.5);
    expect(compensationIssues({ ...base, baseSalary: "12,5" }).values?.baseSalaryMonthly).toBe(12.5);
    expect(compensationIssues({ ...base, baseSalary: "" }).issues.baseSalary).toEqual({ code: "REQUIRED" });
    expect(compensationIssues({ ...base, baseSalary: "0" }).issues.baseSalary).toMatchObject({ code: "TOO_SMALL" });
  });
  it(">2 decimals, negative, junk, ceiling are inline errors", () => {
    expect(compensationIssues({ ...base, baseSalary: "100.123" }).issues.baseSalary).toMatchObject({ code: "TOO_MANY_DECIMALS" });
    expect(compensationIssues({ ...base, baseSalary: "-5" }).issues.baseSalary).toMatchObject({ code: "NEGATIVE" });
    expect(compensationIssues({ ...base, baseSalary: "abc" }).issues.baseSalary).toMatchObject({ code: "NOT_A_NUMBER" });
    expect(compensationIssues({ ...base, baseSalary: "99999999999" }).issues.baseSalary).toMatchObject({ code: "TOO_LARGE" });
  });
  it("hybrid: standard hours decimal ≤ 9999.99, decimal keypad", () => {
    const hy = { ...base, payType: "hybrid" as const, hourlyRate: "25" };
    expect(compensationIssues({ ...hy, standardHours: "180.5" }).values?.standardMonthlyHours).toBe(180.5);
    expect(compensationIssues({ ...hy, standardHours: "10000" }).issues.standardHours).toMatchObject({ code: "TOO_LARGE", max: 9999.99 });
    expect(compensationIssues({ ...hy, standardHours: "" }).values?.standardMonthlyHours).toBeNull();
    expect(numberInputAttrs(STD_HOURS_SPEC).inputMode).toBe("decimal");
  });
  it("commission % 0–100", () => {
    const c = { ...base, commissionEnabled: true };
    expect(compensationIssues({ ...c, commissionRate: "٥" }).values?.commissionRate).toBe(5);
    expect(compensationIssues({ ...c, commissionRate: "101" }).issues.commissionRate).toMatchObject({ code: "TOO_LARGE", max: 100 });
    expect(compensationIssues({ ...c, commissionRate: "" }).issues.commissionRate).toEqual({ code: "REQUIRED" });
    // Server allows 3 decimals on commissionRate.
    expect(compensationIssues({ ...c, commissionRate: "2.125" }).values?.commissionRate).toBe(2.125);
    expect(compensationIssues({ ...c, commissionRate: "2.1255" }).issues.commissionRate).toMatchObject({ code: "TOO_MANY_DECIMALS" });
    expect(parseNumberField("100", COMMISSION_SPEC).ok).toBe(true);
    // Disabled commission sends 0 as before.
    expect(compensationIssues(base).values?.commissionRate).toBe(0);
  });
  it("effective date must be a real day", () => {
    expect(compensationIssues({ ...base, effectiveFrom: "2026-02-30" }).issues.effectiveFrom).toEqual({ code: "INVALID_DATE" });
    expect(compensationIssues({ ...base, effectiveFrom: "" }).issues.effectiveFrom).toEqual({ code: "REQUIRED" });
  });
  it("no type=number and no hard-coded English left in the editor", () => {
    const src = read("components/team/CompensationEditor.tsx");
    expect(src).not.toContain('type="number"');
    expect(src).not.toContain('"e.g. 5"');
    expect(src).not.toContain('"Commission %"');
    expect(src).not.toContain("Commission on sales");
    expect(src).not.toContain("toISOString().slice(0, 10)");
    expect(en.app.team.compensation.form.commissionAria).toBe("Commission %");
    expect(ar.app.team.compensation.form.commissionAria).toBeTruthy();
  });
});

describe("payroll adjustment", () => {
  it("positive magnitude, sign from kind (unchanged); ≤ 2 dp; Arabic digits", () => {
    expect(adjustmentIssues({ amount: "١٥٠٫٢٥", reason: "" }).amount).toBe(150.25);
    expect(adjustmentIssues({ amount: "0", reason: "" }).issues.amount).toMatchObject({ code: "TOO_SMALL" });
    expect(adjustmentIssues({ amount: "-5", reason: "" }).issues.amount).toMatchObject({ code: "NEGATIVE" });
    expect(adjustmentIssues({ amount: "5.555", reason: "" }).issues.amount).toMatchObject({ code: "TOO_MANY_DECIMALS" });
    expect(adjustmentIssues({ amount: "", reason: "" }).issues.amount).toEqual({ code: "REQUIRED" });
    expect(adjustmentIssues({ amount: "5", reason: "x".repeat(501) }).issues.reason).toEqual({ code: "TOO_LONG", max: 500 });
    expect(numberInputAttrs(ADJUSTMENT_SPEC).type).toBe("text");
  });
  it("strings localised (no hard-coded Amount / Reason / Employee name…)", () => {
    const detail = read("components/team/PayrollEmployeeDetail.tsx");
    expect(detail).not.toContain('placeholder="Amount"');
    expect(detail).not.toContain('"Reason (optional)"');
    expect(detail).not.toContain('type="number"');
    const reg = read("components/team/PayrollRegister.tsx");
    expect(reg).not.toContain('"Employee name…"');
    expect(en.app.team.payrollForm.searchPlaceholder).toBe("Employee name…");
    expect(ar.app.team.payrollForm.amountPlaceholder).toBe("المبلغ");
  });
  it("month picker accepts only a real YYYY-MM", () => {
    expect(isPayrollMonth("2026-12")).toBe(true);
    expect(isPayrollMonth("2026-13")).toBe(false);
    expect(isPayrollMonth("")).toBe(false);
  });
});

describe("attendance settings", () => {
  it("valid values parse; Arabic digits folded", () => {
    expect(attendanceSettingsIssues({ workHours: "٨٫٥", overtime: "1.5", grace: "١٥" }).values).toEqual({
      workHoursPerDay: 8.5,
      overtimeMultiplier: 1.5,
      graceMinutesLate: 15,
    });
  });
  it("blank no longer becomes 0 / 1 silently; bounds and integers enforced", () => {
    const r = attendanceSettingsIssues({ workHours: "", overtime: "", grace: "" });
    expect(r.values).toBeNull();
    expect(r.issues).toMatchObject({ workHours: { code: "REQUIRED" }, overtime: { code: "REQUIRED" }, grace: { code: "REQUIRED" } });
    const b = attendanceSettingsIssues({ workHours: "25", overtime: "0.5", grace: "2.5" }).issues;
    expect(b.workHours).toMatchObject({ code: "TOO_LARGE", max: 24 });
    expect(b.overtime).toMatchObject({ code: "TOO_SMALL", min: 1 });
    expect(b.grace).toEqual({ code: "NOT_INTEGER" });
    expect(attendanceSettingsIssues({ workHours: "0", overtime: "1", grace: "121" }).issues.grace).toMatchObject({ code: "TOO_LARGE", max: 120 });
  });
  it("source: no type=number, radius uses the int 10–2000 field", () => {
    const src = read("components/team/AttendanceSettingsEditor.tsx");
    expect(src).not.toContain('type="number"');
    expect(src).not.toContain("Number(locRadius) || 50");
    expect(src).toContain("GEOFENCE_RADIUS_SPEC");
  });
});

describe("leave / tasks", () => {
  it("end ≥ start, real dates, reason ≤ 500", () => {
    expect(leaveIssues({ startDate: "2026-12-07", endDate: "2026-12-01", reason: "" }).range).toEqual({ code: "DATE_RANGE" });
    expect(leaveIssues({ startDate: "2026-12-07", endDate: "2026-12-07", reason: "" }).range).toBeUndefined();
    expect(leaveIssues({ startDate: "", endDate: "2026-12-07", reason: "" }).startDate).toEqual({ code: "REQUIRED" });
    expect(leaveIssues({ startDate: "2026-12-07", endDate: "2026-12-08", reason: "x".repeat(501) }).reason).toEqual({ code: "TOO_LONG", max: 500 });
    expect(read("components/leave/LeaveTab.tsx")).not.toContain("toISOString().slice(0, 10)");
  });
  it("task title 200 / description 2000", () => {
    expect(taskIssues({ title: "", description: "" }).title).toEqual({ code: "REQUIRED" });
    expect(taskIssues({ title: "x".repeat(201), description: "" }).title).toEqual({ code: "TOO_LONG", max: 200 });
    expect(taskIssues({ title: "ok", description: "x".repeat(2001) }).description).toEqual({ code: "TOO_LONG", max: 2000 });
    const src = read("components/tasks/TaskFormModal.tsx");
    expect(src).toContain("maxLength={TASK_TITLE_MAX}");
    expect(src).toContain("maxLength={TASK_DESCRIPTION_MAX}");
  });
  it("messages render in both languages", () => {
    expect(validationText({ code: "TOO_LONG", max: 500 }, en, "en")).toBe("Maximum 500 characters");
    expect(validationText({ code: "INVALID_PHONE" }, ar, "ar")).toBe(ar.common.validation.INVALID_PHONE);
  });
});

describe("collections settings", () => {
  it("stale minutes: Arabic digits folded, int 15–1440", () => {
    expect(staleMinutesFrom("١٢٠")).toBe(120);
    expect(staleMinutesFrom("۶۰")).toBe(60);
    expect(staleMinutesFrom("14")).toBeNull();
    expect(staleMinutesFrom("1441")).toBeNull();
    expect(staleMinutesFrom("30.5")).toBeNull();
    expect(staleMinutesFrom("")).toBeNull();
    expect(staleMinutesFrom("abc")).toBeNull();
  });
  it("review threshold goes through the money parser with the 10,000,000 cap", () => {
    const today = "2026-12-07";
    const d = { ...emptyAccountDraft("wallet"), provider: "vodafone_cash", label: "VF", walletMsisdn: "01012345678" } as Parameters<typeof validateAccountDraft>[0];
    const ok = (v: string) => validateAccountDraft({ ...d, reviewThreshold: v }, { includeL2: true, today });
    const val = (v: string) => { const r = ok(v); return r.ok ? r.body.reviewThreshold : r.errors.review_threshold; };
    expect(val("٣٠٠٠٫٥")).toBe(3000.5);
    expect(val("3,000.50")).toBe(3000.5);
    expect(val("10000001")).toBe("fields.reviewThreshold.invalid");
    expect(val("1.234")).toBe("fields.reviewThreshold.invalid");
    expect(val("-1")).toBe("fields.reviewThreshold.invalid");
  });
  it("account form: label maxLength 60 = server, holder 80, IBAN 64", () => {
    const src = read("components/collections/AccountFormModal.tsx");
    expect(src).toContain("maxLength={60}");
    expect(src).not.toContain("maxLength={80}\n              placeholder={fields.label.placeholder}");
    expect(src).toContain("maxLength={64}");
  });
});

describe("server errors and duplicate submit", () => {
  const body = {
    error: "VALIDATION_ERROR",
    message: "Maximum 80 characters",
    fields: [{ path: "displayName", code: "TOO_LONG", max: 80 }],
  };
  it("VALIDATION_ERROR shows the message and maps fields onto the employee form", () => {
    expect(apiErrorMessage(body, "fallback")).toBe("Maximum 80 characters");
    expect(apiFieldErrors(body, en, "en")).toEqual({ displayName: "Maximum 80 characters" });
    expect(apiErrorMessage({ error: "USERNAME_TAKEN" }, "fallback")).toBe("USERNAME_TAKEN");
  });
  it("collections dialogs show the server message for VALIDATION_ERROR", () => {
    const e = new CollectionsApiError({ code: "VALIDATION_ERROR", status: 400, body });
    expect(serverMessageOf(e)).toBe("Maximum 80 characters");
    expect(errorCopy(e.code, [{}], "failed", serverMessageOf(e))).toBe("Maximum 80 characters");
    expect(errorCopy("COLLECTION_NOT_PENDING", [{ COLLECTION_NOT_PENDING: "stale" }], "failed", undefined)).toBe("stale");
    for (const f of ["ReopenDialog", "ConfirmDialog", "EditCollectionDialog", "RejectDialog", "CreditDetailModal", "UnrecognisedList", "PasteDialog", "AccountFormModal"]) {
      expect(read(`components/collections/${f}.tsx`), f).toContain("serverMessageOf(e)");
    }
  });
  it("create / save / confirm buttons go through the submit lock", async () => {
    for (const f of [
      "components/settings/EmployeeFormModal.tsx",
      "components/team/CompensationEditor.tsx",
      "components/team/AttendanceSettingsEditor.tsx",
      "components/team/SelfCheckIn.tsx",
      "components/tasks/TaskFormModal.tsx",
      "components/leave/LeaveTab.tsx",
      "components/collections/AccountFormModal.tsx",
      "components/collections/RejectDialog.tsx",
    ]) {
      expect(read(f), f).toContain("useSubmitLock()");
    }
    const lock = createSubmitLock();
    let n = 0;
    const slow = () => new Promise<void>((r) => { n++; setTimeout(r, 5); });
    await Promise.all([lock.run(slow), lock.run(slow)]);
    expect(n).toBe(1);
  });
});
