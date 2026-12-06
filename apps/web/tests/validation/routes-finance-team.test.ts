/**
 * Input-validation pass (server) — suppliers / purchase orders / payments,
 * expenses / money movements / recurring templates, payroll / compensation /
 * attendance settings, shop + loyalty settings, collections accounts.
 * Real handlers; auth and the repo writers are faked (the rest of each repo
 * module is the real one).
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const C = vi.hoisted(() => ({
  T: "11111111-1111-4111-8111-111111111111",
  U: "22222222-2222-4222-8222-222222222222",
  B: "33333333-3333-4333-8333-333333333333",
  ID: "44444444-4444-4444-8444-444444444444",
  CAT: "55555555-5555-4555-8555-555555555555",
}));

vi.mock("@/lib/api/auth-helpers", () => {
  const ctx = { userId: C.U, tenantId: C.T, branchId: C.B, role: "owner", permissions: [], walls: [], allowedBranchIds: [] };
  const ok = async () => ({ ok: true, ctx });
  return {
    requireTenant: vi.fn(ok),
    requireTenantWithBranch: vi.fn(ok),
    requirePermission: vi.fn(ok),
    requirePermissionWithBranch: vi.fn(ok),
    requirePermissionWithBranchEnforced: vi.fn(ok),
    requirePermissionAudited: vi.fn(ok),
    forbidDuringImpersonation: vi.fn(async () => null),
  };
});
vi.mock("@/lib/api/branch-context", async (orig) => ({
  ...(await orig<object>()),
  resolveActiveBranch: vi.fn(async () => ({ ok: true, branchId: C.B })),
}));
vi.mock("@/lib/api/tenant-rate-limit", () => ({ checkTenantRateLimit: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/repo/activity", () => ({ logActivity: vi.fn() }));
vi.mock("@/lib/notifications/dispatch", () => ({ fanoutEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/finance/audit", () => ({ auditFinancial: vi.fn(async () => undefined) }));
vi.mock("@/lib/repo/suppliers", async (orig) => ({ ...(await orig<object>()), addSupplier: vi.fn(async () => ({ id: "sup" })) }));
vi.mock("@/lib/repo/purchase-orders", async (orig) => ({ ...(await orig<object>()), createPurchaseOrder: vi.fn(async () => ({ id: "po" })) }));
vi.mock("@/lib/repo/purchase-payments", async (orig) => ({ ...(await orig<object>()), recordPayment: vi.fn(async () => ({ id: "pay" })) }));
vi.mock("@/lib/repo/operations", async (orig) => ({ ...(await orig<object>()), addExpense: vi.fn(async () => ({ id: "exp" })) }));
vi.mock("@/lib/finance/expense-mutations", async (orig) => ({ ...(await orig<object>()), createFinanceExpense: vi.fn(async () => ({ id: "fe" })) }));
vi.mock("@/lib/finance/money-movement-mutations", async (orig) => ({ ...(await orig<object>()), createMoneyMovement: vi.fn(async () => ({ id: "mm" })) }));
vi.mock("@/lib/repo/payroll", async (orig) => ({ ...(await orig<object>()), createCompensation: vi.fn(async () => ({ id: "comp" })) }));
vi.mock("@/lib/repo/team", async (orig) => ({ ...(await orig<object>()), getManagedMember: vi.fn(async () => ({ userId: C.ID })) }));
vi.mock("@/lib/repo/payroll-periods", async (orig) => ({ ...(await orig<object>()), createPayrollAdjustment: vi.fn(async () => ({ id: "adj", employeeId: C.ID, periodMonth: new Date("2026-11-01"), kind: "deduction", amount: "-150.50", reason: null, createdAt: new Date() })) }));
vi.mock("@/lib/repo/attendance", async (orig) => ({ ...(await orig<object>()), upsertAttendanceSettings: vi.fn(async () => ({})) }));

import * as suppliers from "@/lib/repo/suppliers";
import * as pos from "@/lib/repo/purchase-orders";
import * as payments from "@/lib/repo/purchase-payments";
import * as ops from "@/lib/repo/operations";
import * as fexp from "@/lib/finance/expense-mutations";
import * as mm from "@/lib/finance/money-movement-mutations";
import * as payroll from "@/lib/repo/payroll";
import * as periods from "@/lib/repo/payroll-periods";
import * as attendance from "@/lib/repo/attendance";
import { POST as createSupplier } from "@/app/api/suppliers/route";
import { POST as createPo } from "@/app/api/purchase-orders/route";
import { POST as poPayment } from "@/app/api/purchase-orders/[id]/payments/route";
import { POST as legacyExpense } from "@/app/api/expenses/route";
import { POST as financeExpense } from "@/app/api/financials/expenses/route";
import { POST as moneyMovement } from "@/app/api/financials/money-movements/route";
import { POST as compensation } from "@/app/api/team/[userId]/compensation/route";
import { POST as payrollAdjustment } from "@/app/api/payroll/adjustments/route";
import { PUT as attendanceSettings } from "@/app/api/attendance/settings/route";
import { PATCH as settingsPatch } from "@/app/api/settings/route";
import { accountCreateSchema, settingsPatchSchema } from "@/lib/collections/schemas";
import { invalidRequest } from "@/lib/collections/route-helpers";
import { MONEY_STORAGE_MAX } from "@/lib/validation/schemas";

const req = (body: unknown, method = "POST") =>
  new NextRequest("http://localhost/api/x", { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } });
const idp = () => ({ params: Promise.resolve({ id: C.ID }) });
const uidp = () => ({ params: Promise.resolve({ userId: C.ID }) });

async function expectField(res: Response, path: string, code: string, extra: Record<string, unknown> = {}) {
  expect(res.status).toBe(400);
  const body = await res.json();
  expect(body.error).toBe("VALIDATION_ERROR");
  expect(body.fields).toEqual(expect.arrayContaining([{ path, code, ...extra }]));
  expect(body.message).toBeTruthy();
  return body;
}

beforeEach(() => vi.clearAllMocks());

describe("suppliers / purchase orders / payments (§6)", () => {
  it("supplier texts are trimmed and bounded; phone stays free text (rule 13/14)", async () => {
    expect((await createSupplier(req({ name: "  ABC  ", phone: "0225551234 ext 3", email: "" }))).status).toBe(201);
    expect(vi.mocked(suppliers.addSupplier).mock.calls[0][2]).toMatchObject({ name: "ABC", phone: "0225551234 ext 3" });
    await expectField(await createSupplier(req({ name: "x".repeat(121) })), "name", "TOO_LONG", { max: 120 });
    await expectField(await createSupplier(req({ name: "A", email: "not-an-email" })), "email", "INVALID_EMAIL");
  });

  it("PO lines: integer quantity ≥ 1, unit cost ≤ 2 dp; Arabic digits fold", async () => {
    const line = { productName: "Item", quantity: "٣", unitCost: "١٢٫٥" };
    expect((await createPo(req({ supplierId: C.ID, items: [line] }))).status).toBe(201);
    expect(vi.mocked(pos.createPurchaseOrder).mock.calls[0][1]).toMatchObject({ items: [{ productName: "Item", quantity: 3, unitCost: 12.5 }] });
    await expectField(await createPo(req({ supplierId: C.ID, items: [{ ...line, quantity: 1.5 }] })), "items.0.quantity", "NOT_INTEGER");
    await expectField(await createPo(req({ supplierId: C.ID, items: [{ ...line, quantity: 0 }] })), "items.0.quantity", "TOO_SMALL", { min: 1 });
    await expectField(await createPo(req({ supplierId: C.ID, items: [{ ...line, unitCost: 1.999 }] })), "items.0.unitCost", "TOO_MANY_DECIMALS", { decimals: 2 });
  });

  it("PO payment: > 0, ≤ 2 dp, storage ceiling (overpay stays client-only, rule 11)", async () => {
    expect((await poPayment(req({ amount: 500.25 }), idp())).status).toBe(201);
    expect(vi.mocked(payments.recordPayment).mock.calls[0][2]).toMatchObject({ amount: 500.25 });
    await expectField(await poPayment(req({ amount: 0 }), idp()), "amount", "TOO_SMALL", { min: 0.01 });
    await expectField(await poPayment(req({ amount: -5 }), idp()), "amount", "NEGATIVE");
    await expectField(await poPayment(req({ amount: 1e12 }), idp()), "amount", "TOO_LARGE", { max: MONEY_STORAGE_MAX });
  });
});

describe("expenses / money movements / recurring templates (§7)", () => {
  it("legacy /api/expenses (also recurring templates): 0 still allowed (rule 6), ≤ 2 dp, ceiling", async () => {
    expect((await legacyExpense(req({ title: "Rent", amount: "٠", category: "rent", isRecurring: true, recurrencePeriod: "monthly" }))).status).toBe(201);
    expect(vi.mocked(ops.addExpense).mock.calls[0][1]).toMatchObject({ title: "Rent", amount: 0, isRecurring: true });
    await expectField(await legacyExpense(req({ title: "Rent", amount: 10.001, category: "rent" })), "amount", "TOO_MANY_DECIMALS", { decimals: 2 });
    await expectField(await legacyExpense(req({ title: "Rent", amount: "1e3", category: "rent" })), "amount", "NOT_A_NUMBER");
    await expectField(await legacyExpense(req({ title: "  ", amount: 1, category: "rent" })), "title", "REQUIRED", { min: 1 });
  });

  it("financial expense: same amount rules, invalid date is INVALID_DATE", async () => {
    const ok = { title: "Bill", amount: 1500.5, date: "2026-12-01", categoryId: C.CAT };
    expect((await financeExpense(req(ok))).status).toBe(201);
    expect(vi.mocked(fexp.createFinanceExpense).mock.calls[0][1]).toMatchObject({ amount: 1500.5 });
    await expectField(await financeExpense(req({ ...ok, amount: -1 })), "amount", "NEGATIVE");
    await expectField(await financeExpense(req({ ...ok, date: "not-a-date" })), "date", "INVALID_DATE");
  });

  it("money movement: Persian digits fold; overflow is TOO_LARGE", async () => {
    expect((await moneyMovement(req({ kind: "owner_deposit", amount: "۲۰۰" }))).status).toBe(201);
    expect(vi.mocked(mm.createMoneyMovement).mock.calls[0][1]).toMatchObject({ amount: 200 });
    await expectField(await moneyMovement(req({ kind: "owner_deposit", amount: 1e11 })), "amount", "TOO_LARGE", { max: MONEY_STORAGE_MAX });
  });
});

describe("payroll / compensation / attendance (§9)", () => {
  it("compensation: money ≤ 2 dp, hours ≤ 9999.99 (decimals kept), commission 0–100 with 3 dp", async () => {
    const ok = { payType: "hybrid", baseSalaryMonthly: "٥٠٠٠", hourlyRate: 25.5, standardMonthlyHours: 173.33, commissionRate: 2.5 };
    expect((await compensation(req(ok), uidp())).status).toBe(201);
    expect(vi.mocked(payroll.createCompensation).mock.calls[0][1]).toMatchObject({ baseSalaryMonthly: 5000, hourlyRate: 25.5, standardMonthlyHours: 173.33, commissionRate: 2.5 });
    await expectField(await compensation(req({ ...ok, commissionRate: 100.5 }), uidp()), "commissionRate", "TOO_LARGE", { max: 100 });
    await expectField(await compensation(req({ ...ok, commissionRate: 1.2345 }), uidp()), "commissionRate", "TOO_MANY_DECIMALS", { decimals: 3 });
    await expectField(await compensation(req({ ...ok, standardMonthlyHours: 10_000 }), uidp()), "standardMonthlyHours", "TOO_LARGE", { max: 9999.99 });
    await expectField(await compensation(req({ ...ok, baseSalaryMonthly: 1e11 }), uidp()), "baseSalaryMonthly", "TOO_LARGE", { max: MONEY_STORAGE_MAX });
  });

  it("compensation pay-type rules are field errors (were hard-coded Arabic sentences)", async () => {
    await expectField(await compensation(req({ payType: "fixed" }), uidp()), "baseSalaryMonthly", "REQUIRED");
    await expectField(await compensation(req({ payType: "hourly" }), uidp()), "hourlyRate", "REQUIRED");
    const body = await (await compensation(req({ payType: "hourly" }), uidp())).json();
    expect(JSON.stringify(body)).not.toContain("أدخل الأجر");
  });

  it("payroll adjustment: signed, ≤ 2 dp, ± ceiling; sign-per-kind kept (now a field error); month must be real", async () => {
    const ok = { employeeId: C.ID, month: "2026-11", kind: "deduction", amount: "-١٥٠٫٥٠" };
    expect((await payrollAdjustment(req(ok))).status).toBe(201);
    expect(vi.mocked(periods.createPayrollAdjustment).mock.calls[0][1]).toMatchObject({ amount: -150.5 });
    await expectField(await payrollAdjustment(req({ ...ok, amount: 1.555 })), "amount", "TOO_MANY_DECIMALS", { decimals: 2 });
    await expectField(await payrollAdjustment(req({ ...ok, amount: -1e11 })), "amount", "TOO_SMALL", { min: -MONEY_STORAGE_MAX });
    await expectField(await payrollAdjustment(req({ ...ok, month: "2026-13" })), "month", "INVALID_FORMAT");
    await expectField(await payrollAdjustment(req({ ...ok, kind: "bonus" })), "amount", "TOO_SMALL", { min: 0.01 });
    await expectField(await payrollAdjustment(req({ ...ok, amount: 5 })), "amount", "TOO_LARGE", { max: -0.01 });
    expect(periods.createPayrollAdjustment).toHaveBeenCalledTimes(1);
  });

  it("attendance settings: same limits, ≤ 2 dp, integers for minutes", async () => {
    expect((await attendanceSettings(req({ workHoursPerDay: "٧٫٥", overtimeMultiplier: 1.5, graceMinutesLate: 10 }, "PUT"))).status).toBe(200);
    expect(vi.mocked(attendance.upsertAttendanceSettings).mock.calls[0][1]).toEqual({ workHoursPerDay: 7.5, overtimeMultiplier: 1.5, graceMinutesLate: 10 });
    await expectField(await attendanceSettings(req({ workHoursPerDay: 0 }, "PUT")), "workHoursPerDay", "TOO_SMALL", { min: 0.01 });
    await expectField(await attendanceSettings(req({ workHoursPerDay: 25 }, "PUT")), "workHoursPerDay", "TOO_LARGE", { max: 24 });
    await expectField(await attendanceSettings(req({ overtimeMultiplier: 0.5 }, "PUT")), "overtimeMultiplier", "TOO_SMALL", { min: 1 });
    await expectField(await attendanceSettings(req({ graceMinutesLate: 2.5 }, "PUT")), "graceMinutesLate", "NOT_INTEGER");
  });
});

describe("settings / loyalty (§10)", () => {
  it("loyalty rates keep their 0–100 / 0–1000 limits, ≤ 4 dp (numeric(8,4)); junk is never 0", async () => {
    await expectField(await settingsPatch(req({ loyaltyPointsPerEgp: 101 }, "PATCH")), "loyaltyPointsPerEgp", "TOO_LARGE", { max: 100 });
    await expectField(await settingsPatch(req({ loyaltyEgpPerPoint: 1000.5 }, "PATCH")), "loyaltyEgpPerPoint", "TOO_LARGE", { max: 1000 });
    await expectField(await settingsPatch(req({ loyaltyEgpPerPoint: 0.12345 }, "PATCH")), "loyaltyEgpPerPoint", "TOO_MANY_DECIMALS", { decimals: 4 });
    await expectField(await settingsPatch(req({ loyaltyPointsPerEgp: "abc" }, "PATCH")), "loyaltyPointsPerEgp", "NOT_A_NUMBER");
    await expectField(await settingsPatch(req({ loyaltyPointsPerEgp: -1 }, "PATCH")), "loyaltyPointsPerEgp", "NEGATIVE");
    await expectField(await settingsPatch(req({ shopName: "x".repeat(121) }, "PATCH")), "shopName", "TOO_LONG", { max: 120 });
  });
});

describe("collections accounts / settings (§8)", () => {
  const base = { rail: "wallet", provider: "vodafone_cash", label: "  Main  " };
  it("review threshold: Arabic digits fold, > 2 dp refused (numbers too), existing 10,000,000 cap", () => {
    const ok = accountCreateSchema.safeParse({ ...base, reviewThreshold: "١٠٠٠٫٥" });
    expect(ok.success && ok.data.reviewThreshold).toBe(1000.5);
    expect(ok.success && ok.data.label).toBe("Main");
    expect(accountCreateSchema.safeParse({ ...base, reviewThreshold: 12.345 }).success).toBe(false);
    expect(accountCreateSchema.safeParse({ ...base, reviewThreshold: 10_000_001 }).success).toBe(false);
    expect(accountCreateSchema.safeParse({ ...base, label: "x".repeat(61) }).success).toBe(false);
  });

  it("wallet opened-on must be a real calendar day", () => {
    expect(accountCreateSchema.safeParse({ ...base, walletOpenedOn: "2026-02-28" }).success).toBe(true);
    expect(accountCreateSchema.safeParse({ ...base, walletOpenedOn: "2026-13-45" }).success).toBe(false);
  });

  it("stale-after minutes 15–1440, Arabic digits accepted", () => {
    const r = settingsPatchSchema.safeParse({ collectionsStaleAfterMinutes: "٦٠" });
    expect(r.success && r.data.collectionsStaleAfterMinutes).toBe(60);
    expect(settingsPatchSchema.safeParse({ collectionsStaleAfterMinutes: 14 }).success).toBe(false);
  });

  it("INVALID_REQUEST keeps its code and gains message + fields (no zod text)", async () => {
    const r = accountCreateSchema.safeParse({ ...base, reviewThreshold: 12.345 });
    const res = invalidRequest(r.error!, new Request("http://x", { headers: { cookie: "NEXT_LOCALE=en" } }));
    const body = await res.json();
    expect(res.status).toBe(400);
    expect(body.error).toBe("INVALID_REQUEST");
    expect(body.fields).toEqual([{ path: "reviewThreshold", code: "TOO_MANY_DECIMALS", decimals: 2 }]);
    expect(body.message).toBe("Use at most 2 digits after the decimal point");
    expect(body.detail).toEqual({ path: "reviewThreshold", message: "TOO_MANY_DECIMALS" });
  });
});
