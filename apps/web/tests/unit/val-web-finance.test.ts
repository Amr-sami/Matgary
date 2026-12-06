// Input-validation pass — web: customers / settlements, suppliers & purchase
// orders, expenses & financials, report date filters (inventory §5, 6, 7, 12).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import en from "@matgary/i18n/en";
import ar from "@matgary/i18n/ar";
import {
  SETTLE_AMOUNT_MAX,
  SETTLE_AMOUNT_SPEC,
  amountToField,
  checkSettleAmount,
} from "@/components/customers/settle-amount";
import { SUPPLIER_LIMITS } from "@/components/suppliers/SupplierFormModal";
import { PO_COST_SPEC, PO_NAME_MAX, PO_NOTES_MAX, PO_QTY_SPEC } from "@/components/purchases/PurchaseOrderBuilder";
import { poPaymentSpec } from "@/components/purchases/PaymentModal";
import { MONEY_STORAGE_MAX, parseNumberField, numberFieldValue } from "@/lib/forms/number-field";
import { apiErrorMessage, apiFieldErrors } from "@/lib/forms/api-error";
import { textErrorText } from "@/lib/forms/messages";
import { emailIssue } from "@/lib/forms/phone";
import { createSubmitLock } from "@/lib/forms/submit-lock";
import { isRangeInverted, localDateString } from "@/lib/forms/dates";
import { DateRangePicker } from "@/components/reports/DateRangePicker";
import { PresetChips } from "@/components/financials/PresetChips";
import { DictionaryProvider } from "@/components/i18n/DictionaryProvider";
import type { Dictionary } from "@/lib/i18n/get-dictionary";

const ROOT = path.resolve(__dirname, "../..");
const src = (p: string) => readFileSync(path.join(ROOT, p), "utf8");

const FILES = [
  "components/customers/CustomerSettleModal.tsx",
  "components/customers/InvoiceSettleModal.tsx",
  "app/customers/[phone]/page.tsx",
  "components/suppliers/SupplierFormModal.tsx",
  "components/suppliers/SupplierPaymentModal.tsx",
  "components/purchases/PurchaseOrderBuilder.tsx",
  "components/purchases/PaymentModal.tsx",
  "components/purchases/PurchasesFilters.tsx",
  "components/expenses/ExpenseForm.tsx",
  "app/insights/financials/expenses/page.tsx",
  "app/insights/financials/money-movements/page.tsx",
  "app/insights/financials/recurring/page.tsx",
  "app/insights/financials/categories/page.tsx",
  "components/financials/PresetChips.tsx",
  "components/reports/DateRangePicker.tsx",
  "components/reports/ReportsPageBody.tsx",
  "app/insights/page.tsx",
  "app/activity/page.tsx",
];

describe("customer / invoice settle amount", () => {
  it("accepts Arabic-Indic, Persian digits and the Arabic decimal separator", () => {
    expect(checkSettleAmount("٥٠٠", 1000)).toEqual({ ok: true, amount: 500 });
    expect(checkSettleAmount("۲۵۰", 1000)).toEqual({ ok: true, amount: 250 });
    expect(checkSettleAmount("١٢٫٥٠", 1000)).toEqual({ ok: true, amount: 12.5 });
  });
  it("decimal comma vs thousands separator", () => {
    expect(checkSettleAmount("12,5", 1000)).toEqual({ ok: true, amount: 12.5 });
    expect(checkSettleAmount("1,250", 5000)).toEqual({ ok: true, amount: 1250 });
    expect(checkSettleAmount("1,2,5", 5000)).toMatchObject({ ok: false, reason: "parse" });
  });
  it("rejects >2 decimals, negative, zero, junk; empty is flagged as empty", () => {
    expect(checkSettleAmount("10.005", 100)).toMatchObject({ ok: false, reason: "parse" });
    expect(checkSettleAmount("-5", 100)).toMatchObject({ ok: false, reason: "parse" });
    expect(checkSettleAmount("0", 100)).toMatchObject({ ok: false, reason: "parse", empty: false });
    expect(checkSettleAmount("abc", 100)).toMatchObject({ ok: false, reason: "parse", empty: false });
    expect(checkSettleAmount("", 100)).toEqual({ ok: false, reason: "parse", empty: true });
    expect(checkSettleAmount("   ", 100)).toEqual({ ok: false, reason: "parse", empty: true });
  });
  it("overpay is an error, never silently clamped; paying the exact balance works despite float noise", () => {
    expect(checkSettleAmount("101", 100)).toEqual({ ok: false, reason: "overpay", amount: 101 });
    expect(checkSettleAmount("0.3", 0.1 + 0.2)).toEqual({ ok: true, amount: 0.3 });
    expect(amountToField(0.1 + 0.2)).toBe("0.3");
    expect(amountToField(0)).toBe("");
  });
  it("server cap (POST /api/sales/settle amount max 10,000,000) is the client ceiling", () => {
    expect(SETTLE_AMOUNT_MAX).toBe(10_000_000);
    expect(src("app/api/sales/settle/route.ts")).toMatch(/max(\(|: )10_000_000/);
    expect(parseNumberField("10000000.01", SETTLE_AMOUNT_SPEC)).toMatchObject({ ok: false, error: "TOO_LARGE" });
    expect(checkSettleAmount("10,000,000", 20_000_000)).toEqual({ ok: true, amount: 10_000_000 });
  });
});

describe("manual customer credit (app/customers/[phone])", () => {
  const page = src("app/customers/[phone]/page.tsx");
  const spec = { kind: "money", min: 0.01, max: MONEY_STORAGE_MAX } as const;
  it("amount: positive, ≤ 2 dp, ≤ numeric(12,2) ceiling; the add/deduct toggle carries the sign", () => {
    expect(page).toContain('const CREDIT_AMOUNT_SPEC: NumberFieldSpec = { kind: "money", min: 0.01, max: MONEY_STORAGE_MAX }');
    expect(page).toContain("creditDeduct ? -amount : amount");
    expect(numberFieldValue("٧٥٫٢٥", spec)).toBe(75.25);
    expect(parseNumberField("75.255", spec)).toMatchObject({ ok: false, error: "TOO_MANY_DECIMALS" });
    expect(parseNumberField("-5", spec)).toMatchObject({ ok: false, error: "NEGATIVE" });
    expect(parseNumberField("99999999999", spec)).toMatchObject({ ok: false, error: "TOO_LARGE" });
  });
  it("reason: min 2 / max 500 like the server, inline", () => {
    expect(src("app/api/customers/by-phone/[phone]/credit/route.ts")).toMatch(/reason: (z\.string\(\)\.min\(2\)\.max\(500\)|zText\(500, 2\))/);
    expect(page).toMatch(/CREDIT_REASON_MIN = 2;[\s\S]*CREDIT_REASON_MAX = 500;/);
    const lim = { required: true, min: 2, max: 500 };
    expect(textErrorText("x", lim, en, "en")).toBe("Enter at least 2 characters");
    expect(textErrorText("x".repeat(501), lim, en, "en")).toBe("Maximum 500 characters");
    expect(textErrorText("", lim, ar, "ar")).toBe(ar.common.validation.REQUIRED);
  });
  it("on-screen copy lives in i18n; only the WhatsApp message bodies stay Arabic", () => {
    expect(page).not.toContain("المبلغ بالجنيه");
    expect(page).not.toContain("مثال: تعويض");
    expect(page).not.toContain("تفاصيل العميل");
    const arabicLines = page
      .split("\n")
      .filter((l) => /[؀-ۿ]/.test(l))
      .filter((l) => !/^\s*(\/\/|\*|\{?\/\*)/.test(l.trim()) && !l.trim().startsWith("//"));
    for (const l of arabicLines) expect(l).toMatch(/أهلاً|متجرنا|آجل rows/);
    expect(en.app.customers.detail.wallet.amountLabel).toBe("Amount (EGP)");
    expect(ar.app.customers.detail.wallet.amountLabel).toBe("المبلغ بالجنيه");
  });
});

describe("suppliers", () => {
  it("text maxima equal the server schema (client/server agreement)", () => {
    const route = src("app/api/suppliers/route.ts");
    expect(route).toMatch(/name: (z\.string\(\)\.min\(1\)\.max\(120\)|zText\(120, 1\))/);
    expect(route).toMatch(/phone: (z\.string\(\)\.max\(40\)|zText\(40\))/);
    expect(route).toMatch(/email: z\.string\(\)(\.trim\(\))?\.email\(\)\.max\(120\)/);
    expect(route).toMatch(/address: (z\.string\(\)\.max\(255\)|zText\(255\))/);
    expect(route).toMatch(/notes: (z\.string\(\)\.max\(2000\)|zText\(2000\))/);
    expect(SUPPLIER_LIMITS).toEqual({ name: 120, phone: 40, email: 120, address: 255, notes: 2000 });
  });
  it("email is checked inline; phone is LTR tel free text", () => {
    expect(emailIssue("supplier@example")).toBe("INVALID_EMAIL");
    expect(emailIssue("supplier@example.com")).toBeNull();
    expect(emailIssue("")).toBeNull();
    const modal = src("components/suppliers/SupplierFormModal.tsx");
    expect(modal).toMatch(/type="tel"[\s\S]*dir="ltr"[\s\S]*maxLength=\{SUPPLIER_LIMITS\.phone\}/);
  });
});

describe("purchase orders", () => {
  it("line quantity: integer ≥ 1, never coerced (Math.max(1, Number()||0) is gone)", () => {
    expect(numberFieldValue("٣", PO_QTY_SPEC)).toBe(3);
    expect(parseNumberField("1.5", PO_QTY_SPEC)).toMatchObject({ ok: false, error: "NOT_INTEGER" });
    expect(parseNumberField("0", PO_QTY_SPEC)).toMatchObject({ ok: false, error: "TOO_SMALL", min: 1 });
    expect(parseNumberField("", PO_QTY_SPEC)).toMatchObject({ ok: false, error: "REQUIRED" });
    expect(src("components/purchases/PurchaseOrderBuilder.tsx")).not.toMatch(/Math\.max\((0|1), Number\(/);
  });
  it("unit cost: money ≤ 2 dp, ≥ 0, junk is an error", () => {
    expect(numberFieldValue("12٫50", PO_COST_SPEC)).toBe(12.5);
    expect(numberFieldValue("0", PO_COST_SPEC)).toBe(0);
    expect(parseNumberField("1.234", PO_COST_SPEC)).toMatchObject({ ok: false, error: "TOO_MANY_DECIMALS" });
    expect(parseNumberField("x", PO_COST_SPEC)).toMatchObject({ ok: false, error: "NOT_A_NUMBER" });
  });
  it("name / notes maxima match the server", () => {
    const route = src("app/api/purchase-orders/route.ts");
    expect(route).toMatch(/productName: (z\.string\(\)\.min\(1\)\.max\(200\)|zText\(200, 1\))/);
    expect(route).toMatch(/notes: (z\.string\(\)\.max\(2000\)|zText\(2000\))/);
    expect([PO_NAME_MAX, PO_NOTES_MAX]).toEqual([200, 2000]);
  });
  it("server field errors map back onto the submitted line", () => {
    const body = {
      error: "VALIDATION_ERROR",
      message: "Enter a whole number",
      fields: [{ path: "items.1.quantity", code: "NOT_INTEGER" }],
    };
    const cleaned = [{ uid: "line-1" }, { uid: "line-7" }];
    const mapped = apiFieldErrors(body, en, "en", (p) => {
      const m = /^items\.(\d+)\.(quantity|unitCost|productName)$/.exec(p);
      return m && cleaned[Number(m[1])] ? `${cleaned[Number(m[1])].uid}.${m[2]}` : null;
    });
    expect(mapped).toEqual({ "line-7.quantity": "Enter a whole number" });
    expect(apiErrorMessage(body, "fallback")).toBe("Enter a whole number");
  });
  it("PO payment: > 0, ≤ 2 dp, overpay (> remaining) is an inline error (client-only, rule 11)", () => {
    const spec = poPaymentSpec(250.5);
    expect(numberFieldValue("٢٥٠٫٥", spec)).toBe(250.5);
    expect(parseNumberField("250.51", spec)).toMatchObject({ ok: false, error: "TOO_LARGE", max: 250.5 });
    expect(parseNumberField("0", spec)).toMatchObject({ ok: false, error: "TOO_SMALL" });
    expect(parseNumberField("10.123", spec)).toMatchObject({ ok: false, error: "TOO_MANY_DECIMALS" });
  });
});

describe("expenses & financials", () => {
  it("no hard-coded locale ternary strings in the financials pages", () => {
    for (const f of [
      "app/insights/financials/expenses/page.tsx",
      "app/insights/financials/money-movements/page.tsx",
      "app/insights/financials/recurring/page.tsx",
      "components/financials/PresetChips.tsx",
      "components/reports/DateRangePicker.tsx",
    ]) {
      const s = src(f);
      expect(s, f).not.toMatch(/[؀-ۿ]/);
      expect(s, f).not.toMatch(/locale === "ar"\s*\?\s*"(?!ar-EG")/);
    }
  });
  it("amount 0 stays valid where the server allows it (financials, rule 6); legacy forms keep their > 0", () => {
    expect(src("app/insights/financials/expenses/page.tsx")).toContain('FIN_EXPENSE_AMOUNT_SPEC: NumberFieldSpec = { kind: "money" }');
    expect(src("components/expenses/ExpenseForm.tsx")).toContain('{ kind: "money", min: 0.01 }');
    expect(src("components/suppliers/SupplierPaymentModal.tsx")).toContain('{ kind: "money", min: 0.01 }');
  });
  it("text maxima match the server schemas", () => {
    const fin = src("app/api/financials/expenses/route.ts");
    expect(fin).toMatch(/title: (z\.string\(\)\.min\(1\)\.max\(200\)|zText\(200, 1\))/);
    expect(fin).toMatch(/referenceNumber: (z\.string\(\)\.max\(80\)|zText\(80\))/);
    expect(fin).toMatch(/note: (z\.string\(\)\.max\(500\)|zText\(500\))/);
    expect(src("app/insights/financials/expenses/page.tsx")).toContain("{ title: 200, reference: 80, note: 500 }");
    expect(src("app/api/financials/money-movements/route.ts")).toMatch(/description: (z\.string\(\)\.max\(500\)|zText\(500\))/);
    expect(src("app/insights/financials/money-movements/page.tsx")).toContain("DESCRIPTION_MAX = 500");
  });
  it("'today' defaults are the local calendar day", () => {
    for (const f of FILES) expect(src(f), f).not.toMatch(/toISOString\(\)\.(slice\(0, ?10\)|split\("T"\)\[0\])/);
    expect(src("app/insights/financials/expenses/page.tsx")).toContain("localToday()");
    expect(src("app/insights/financials/money-movements/page.tsx")).toContain("useState(localToday)");
    expect(localDateString(new Date(2026, 11, 7, 1, 0))).toBe("2026-12-07");
  });
  it("legacy fetch wrappers surface the server's localised validation message", () => {
    expect(apiErrorMessage({ error: "VALIDATION_ERROR", message: "Use at most 2 digits after the decimal point" }, "x")).toBe(
      "Use at most 2 digits after the decimal point",
    );
    expect(apiErrorMessage({ error: "INVALID_JSON", message: "bad" }, "x")).toBe("bad");
  });
});

describe("every form in this area", () => {
  it("never uses type=number for money / quantities", () => {
    for (const f of FILES) expect(src(f), f).not.toContain('type="number"');
  });
  it("create / pay / settle buttons are guarded against duplicate submits", () => {
    for (const f of [
      "components/customers/CustomerSettleModal.tsx",
      "components/customers/InvoiceSettleModal.tsx",
      "app/customers/[phone]/page.tsx",
      "components/suppliers/SupplierFormModal.tsx",
      "components/suppliers/SupplierPaymentModal.tsx",
      "components/purchases/PurchaseOrderBuilder.tsx",
      "components/purchases/PaymentModal.tsx",
      "components/expenses/ExpenseForm.tsx",
      "app/insights/financials/expenses/page.tsx",
      "app/insights/financials/money-movements/page.tsx",
      "app/insights/financials/recurring/page.tsx",
    ]) {
      expect(src(f), f).toContain("useSubmitLock");
    }
    expect(src("app/insights/financials/categories/page.tsx")).toContain("inFlight.current");
  });
  it("a double click submits once", async () => {
    const lock = createSubmitLock();
    let posts = 0;
    const post = () => lock.run(async () => { posts++; await new Promise((r) => setTimeout(r, 5)); });
    await Promise.all([post(), post(), post()]);
    expect(posts).toBe(1);
  });
});

describe("date filters: from ≤ to", () => {
  const wrap = (child: ReturnType<typeof createElement>, locale: "en" | "ar" = "en") =>
    renderToStaticMarkup(
      createElement(
        DictionaryProvider,
        { locale, dict: (locale === "en" ? en : ar) as unknown as Dictionary } as Parameters<typeof DictionaryProvider>[0],
        child,
      ),
    );
  it("helper", () => {
    expect(isRangeInverted("2026-12-08", "2026-12-01")).toBe(true);
    expect(isRangeInverted("2026-12-01", "2026-12-08")).toBe(false);
    expect(isRangeInverted("2026-12-01", "")).toBe(false);
  });
  it("reports DateRangePicker shows an inline error and bounds the inputs", () => {
    const bad = wrap(createElement(DateRangePicker, { startDate: "2026-12-08", endDate: "2026-12-01", onRangeChange: () => {} }));
    expect(bad).toContain(en.common.forms.dateRangeInverted);
    expect(bad).toContain('max="2026-12-01"');
    expect(bad).toContain('min="2026-12-08"');
    const ok = wrap(createElement(DateRangePicker, { startDate: "2026-12-01", endDate: "2026-12-08", onRangeChange: () => {} }), "ar");
    expect(ok).not.toContain(ar.common.forms.dateRangeInverted);
    expect(ok).toContain(ar.app.dateRange.today);
  });
  it("financials PresetChips shows the error for an inverted custom range", () => {
    const html = wrap(
      createElement(PresetChips, {
        value: "custom",
        onChange: () => {},
        customFrom: "2026-12-08",
        customTo: "2026-12-01",
        onCustomChange: () => {},
      }),
    );
    expect(html).toContain(en.common.forms.dateRangeInverted);
    expect(html).toContain(en.app.dateRange.custom);
  });
  it("purchases, insights and activity filters check the range too", () => {
    for (const f of ["components/purchases/PurchasesFilters.tsx", "app/insights/page.tsx", "app/activity/page.tsx"]) {
      expect(src(f), f).toContain("isRangeInverted(");
      expect(src(f), f).toContain("dateRangeInverted");
    }
  });
});
