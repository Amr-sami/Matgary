// Input-validation pass — POS sale form, quick-add, edit sale, print options,
// sales filters, returns (inventory §3–4, web rows).
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import en from "@matgary/i18n/en";
import {
  SALE_LIMITS,
  applyCreditSpec,
  customDateIssue,
  customerPhoneIssue,
  discountIssue,
  editSaleFieldForPath,
  paidNowSpec,
  priceIssue,
  qtyIssue,
  redeemPointsSpec,
  saleFieldForPath,
  textMaxIssue,
} from "@/components/sales/sale-form-validation";
import { numberFieldValue, parseNumberField } from "@/lib/forms/number-field";
import { piastersOf, validateTransfer, EMPTY_TRANSFER } from "@/components/collections/rules";
import { PRINT_COPIES_SPEC, PRINT_HEIGHT_SPEC, PRINT_WIDTH_SPEC } from "@/components/sales/PrintOptionsModal";
import { ApiError, apiFieldErrors } from "@/lib/forms/api-error";
import { createSubmitLock } from "@/lib/forms/submit-lock";
import { localToday } from "@/lib/forms/dates";
import { recordCartSaleOfflineAware } from "@/lib/offline/recordCartSale";

const root = path.resolve(__dirname, "../..");
const src = (p: string) => readFileSync(path.join(root, p), "utf8");

describe("POS line: quantity / unit price", () => {
  it("quantity is a whole number ≥ 1; Arabic / Persian digits accepted", () => {
    expect(qtyIssue("٣")).toBeNull();
    expect(qtyIssue("۱۲")).toBeNull();
    expect(qtyIssue("1.5")).toMatchObject({ code: "NOT_INTEGER" });
    expect(qtyIssue("0")).toMatchObject({ code: "TOO_SMALL", min: 1 });
    expect(qtyIssue("")).toMatchObject({ code: "REQUIRED" });
    expect(qtyIssue("   ")).toMatchObject({ code: "REQUIRED" });
    expect(qtyIssue("-2")).toMatchObject({ code: "NEGATIVE" });
    expect(qtyIssue("abc")).toMatchObject({ code: "NOT_A_NUMBER" });
    expect(qtyIssue("99999999999")).toMatchObject({ code: "TOO_LARGE" });
  });
  it("unit price: money, ≤ 2 dp, client minimum 1 (rule 1), server ceiling", () => {
    expect(priceIssue("١٢٫٥٠")).toBeNull();
    expect(priceIssue("12,5")).toBeNull();
    expect(priceIssue("1,250.75")).toBeNull();
    expect(priceIssue("12.345")).toMatchObject({ code: "TOO_MANY_DECIMALS", decimals: 2 });
    expect(priceIssue("0.5")).toMatchObject({ code: "TOO_SMALL", min: 1 });
    expect(priceIssue("10000000.01")).toMatchObject({ code: "TOO_LARGE", max: SALE_LIMITS.pricePerUnitMax });
    expect(priceIssue("1,2,3")).toMatchObject({ code: "NOT_A_NUMBER" });
  });
});

describe("POS discounts", () => {
  it("percentage 0–100 (> 100 is an error, not a silent cap)", () => {
    expect(discountIssue("100", "percentage", 0)).toBeNull();
    expect(discountIssue("12.5", "percentage", 0)).toBeNull();
    expect(discountIssue("101", "percentage", 0)).toMatchObject({ code: "TOO_LARGE", max: 100 });
    expect(discountIssue("-5", "percentage", 0)).toMatchObject({ code: "NEGATIVE" });
    expect(discountIssue("", "percentage", 0)).toBeNull(); // no discount
  });
  it("fixed ≤ what it discounts, ≤ 2 dp", () => {
    expect(discountIssue("50", "fixed", 100)).toBeNull();
    expect(discountIssue("150", "fixed", 100)).toMatchObject({ code: "TOO_LARGE", max: 100 });
    expect(discountIssue("5.555", "fixed", 100)).toMatchObject({ code: "TOO_MANY_DECIMALS" });
  });
});

describe("POS loyalty / deferred", () => {
  it("redeem points: whole numbers ≤ wallet (no silent floor)", () => {
    expect(numberFieldValue("٢٠", redeemPointsSpec(50))).toBe(20);
    expect(parseNumberField("2.7", redeemPointsSpec(50))).toMatchObject({ ok: false, error: "NOT_INTEGER" });
    expect(parseNumberField("60", redeemPointsSpec(50))).toMatchObject({ ok: false, error: "TOO_LARGE", max: 50 });
    expect(numberFieldValue("", redeemPointsSpec(50))).toBeNull();
    expect(parseNumberField("5", redeemPointsSpec(5_000_000))).toMatchObject({ ok: true });
    expect(redeemPointsSpec(5_000_000).max).toBe(SALE_LIMITS.redeemPointsMax);
  });
  it("apply credit: ≤ 2 dp, ≤ wallet credit", () => {
    expect(numberFieldValue("10.25", applyCreditSpec(20))).toBe(10.25);
    expect(parseNumberField("10.255", applyCreditSpec(20))).toMatchObject({ ok: false, error: "TOO_MANY_DECIMALS" });
    expect(parseNumberField("25", applyCreditSpec(20))).toMatchObject({ ok: false, error: "TOO_LARGE" });
  });
  it("paid now: over the total is an error (was clamped silently)", () => {
    expect(numberFieldValue("٥٠٠", paidNowSpec(800))).toBe(500);
    expect(parseNumberField("900", paidNowSpec(800))).toMatchObject({ ok: false, error: "TOO_LARGE", max: 800 });
    expect(parseNumberField("abc", paidNowSpec(800))).toMatchObject({ ok: false, error: "NOT_A_NUMBER" });
    expect(numberFieldValue("", paidNowSpec(800))).toBeNull();
  });
});

describe("POS customer / note / date", () => {
  it("customer phone: Egyptian mobile or empty", () => {
    expect(customerPhoneIssue("")).toBeNull();
    expect(customerPhoneIssue("01012345678")).toBeNull();
    expect(customerPhoneIssue("٠١٠١٢٣٤٥٦٧٨")).toBeNull();
    expect(customerPhoneIssue("+20 101 234 5678")).toBeNull();
    expect(customerPhoneIssue("0101234")).toMatchObject({ code: "INVALID_PHONE" });
    expect(customerPhoneIssue("0223456789")).toMatchObject({ code: "INVALID_PHONE" }); // landline
    expect(customerPhoneIssue("1".repeat(41))).toMatchObject({ code: "TOO_LONG", max: 40 });
  });
  it("overlong note / name", () => {
    expect(textMaxIssue("a".repeat(500), SALE_LIMITS.noteMax)).toBeNull();
    expect(textMaxIssue("a".repeat(501), SALE_LIMITS.noteMax)).toMatchObject({ code: "TOO_LONG", max: 500 });
    expect(textMaxIssue("a".repeat(121), SALE_LIMITS.customerNameMax)).toMatchObject({ code: "TOO_LONG" });
  });
  it("back-dated day: real date, not in the future, not before the allowed window", () => {
    expect(customDateIssue("2026-12-05", "2026-12-06", "2026-12-04")).toBeNull();
    expect(customDateIssue("2026-12-07", "2026-12-06")).toBe("FUTURE_DATE");
    expect(customDateIssue("2026-02-30", "2026-12-06")).toBe("INVALID_DATE");
    expect(customDateIssue("", "2026-12-06")).toBe("INVALID_DATE");
    expect(customDateIssue("2026-12-01", "2026-12-06", "2026-12-04")).toBe("TOO_EARLY");
    expect(customDateIssue("2026-12-01", "2026-12-06", undefined)).toBeNull();
  });
  it("the sale form's 'today' is the local day helper (no toISOString UTC day)", () => {
    const hook = src("hooks/useOrderAdjustments.ts");
    expect(hook).not.toMatch(/toISOString\(\)\.slice\(0, ?10\)/);
    expect(hook).toContain("localToday()");
    expect(src("components/sales/SaleForm.tsx")).not.toMatch(/toISOString\(\)\.slice\(0, ?10\)/);
    expect(src("components/sales/EditSaleModal.tsx")).not.toMatch(/toISOString\(\)\.slice\(0, ?10\)/);
    expect(localToday(new Date(2026, 11, 7, 0, 30))).toBe("2026-12-07");
  });
});

describe("server field errors → POS fields", () => {
  const body = {
    error: "VALIDATION_ERROR",
    message: "The maximum is 100",
    fields: [
      { path: "options.orderDiscountValue", code: "TOO_LARGE", max: 100 },
      { path: "options.customerPhone", code: "INVALID_PHONE" },
      { path: "options.applyCreditEgp", code: "TOO_MANY_DECIMALS", decimals: 2 },
      { path: "lines.0.quantity", code: "NOT_INTEGER" },
    ],
  };
  it("maps option paths to the form fields; line paths fall back to the message", () => {
    const f = apiFieldErrors(body, en, "en", saleFieldForPath);
    expect(f).toEqual({
      orderDiscount: "The maximum is 100",
      customerPhone: en.common.validation.INVALID_PHONE,
      applyCredit: "Use at most 2 digits after the decimal point",
    });
    expect(new ApiError(400, body).message).toBe("The maximum is 100");
  });
  it("edit-sale paths", () => {
    expect(editSaleFieldForPath("quantitySold")).toBe("quantity");
    expect(editSaleFieldForPath("discountValue")).toBe("discount");
    expect(editSaleFieldForPath("x")).toBeNull();
  });
});

describe("recordCartSaleOfflineAware surfaces the validation contract", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("a 400 VALIDATION_ERROR throws ApiError with the localised message (not queued)", async () => {
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            error: "VALIDATION_ERROR",
            message: "Enter a whole number",
            fields: [{ path: "lines.0.quantity", code: "NOT_INTEGER" }],
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        ),
      ),
    );
    const err = await recordCartSaleOfflineAware(
      { tenantId: "t", branchId: "b", userId: "u", actor: "self" },
      [{ productId: "00000000-0000-4000-8000-000000000001", quantity: 1, pricePerUnit: 10 }],
    ).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.message).toBe("Enter a whole number");
    expect(err.fields[0]).toMatchObject({ path: "lines.0.quantity", code: "NOT_INTEGER" });
  });
  it("a legacy 4xx code is still the message", async () => {
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "OVERSELL_FORBIDDEN" }), { status: 403 })),
    );
    const err = await recordCartSaleOfflineAware(
      { tenantId: "t", branchId: "b", userId: "u", actor: "self" },
      [{ productId: "00000000-0000-4000-8000-000000000001", quantity: 1, pricePerUnit: 10 }],
    ).catch((e) => e);
    expect(err.message).toBe("OVERSELL_FORBIDDEN");
  });
});

describe("transfer part amount (shared parser)", () => {
  it("decimal comma, Arabic digits, thousands; junk and >2 dp invalid", () => {
    expect(piastersOf("12,5")).toBe(1250);
    expect(piastersOf("١٢٫٥")).toBe(1250);
    expect(piastersOf("1,234")).toBe(123400);
    expect(piastersOf("2,700.00")).toBe(270000);
    expect(piastersOf("12.345")).toBeNull();
    expect(piastersOf("abc")).toBeNull();
    expect(piastersOf("-5")).toBeNull();
    expect(piastersOf(12.5)).toBe(1250);
  });
  it("validateTransfer still flags a bad split amount", () => {
    const draft = { ...EMPTY_TRANSFER, parts: [
      { accountId: "a", amount: "abc", payerPhoneLast4: "", payerReference: "" },
      { accountId: "b", amount: "50", payerPhoneLast4: "", payerReference: "" },
    ] };
    const r = validateTransfer({
      method: "instapay",
      draft,
      total: 100,
      listed: [],
      accountsKnown: false,
      requireAccount: false,
    } as Parameters<typeof validateTransfer>[0]);
    expect(r.errors.some((e) => e.code === "part_amount_invalid")).toBe(true);
  });
});

describe("print options (local integers)", () => {
  it("width 20–420, height 0–1000 or empty (auto), copies 1–10", () => {
    expect(numberFieldValue("٨٠", PRINT_WIDTH_SPEC)).toBe(80);
    expect(parseNumberField("5000", PRINT_WIDTH_SPEC)).toMatchObject({ ok: false, error: "TOO_LARGE", max: 420 });
    expect(parseNumberField("10", PRINT_WIDTH_SPEC)).toMatchObject({ ok: false, error: "TOO_SMALL", min: 20 });
    expect(parseNumberField("80.5", PRINT_WIDTH_SPEC)).toMatchObject({ ok: false, error: "NOT_INTEGER" });
    expect(numberFieldValue("", PRINT_HEIGHT_SPEC)).toBeNull();
    expect(parseNumberField("11", PRINT_COPIES_SPEC)).toMatchObject({ ok: false, error: "TOO_LARGE", max: 10 });
    expect(parseNumberField("0", PRINT_COPIES_SPEC)).toMatchObject({ ok: false, error: "TOO_SMALL" });
  });
});

describe("duplicate submit", () => {
  it("a double click on submit runs the sale once", async () => {
    const lock = createSubmitLock();
    let posts = 0;
    let done!: () => void;
    const p1 = lock.run(() => new Promise<void>((r) => { posts++; done = r; }));
    const p2 = lock.run(async () => { posts++; });
    done();
    await Promise.all([p1, p2]);
    expect(posts).toBe(1);
  });
  it("POS, quick-add, edit-sale and return modals use the submit lock", () => {
    for (const f of [
      "components/sales/SaleForm.tsx",
      "components/sales/QuickAddProductModal.tsx",
      "components/sales/EditSaleModal.tsx",
      "components/returns/ReturnModal.tsx",
    ]) {
      expect(src(f), f).toContain("useSubmitLock()");
    }
  });
});

describe("markup rules (source)", () => {
  const files = [
    "components/sales/SaleForm.tsx",
    "components/sales/QuickAddProductModal.tsx",
    "components/sales/EditSaleModal.tsx",
    "components/sales/PrintOptionsModal.tsx",
    "components/returns/ReturnModal.tsx",
    "components/collections/TransferPanel.tsx",
  ];
  it("no type=\"number\" on money / qty / percent fields", () => {
    for (const f of files) expect(src(f), f).not.toContain('type="number"');
  });
  it("text inputs carry the server maxLength", () => {
    expect(src("components/sales/CustomerAutocomplete.tsx")).toContain("phone: 40");
    expect(src("components/sales/CustomerAutocomplete.tsx")).toContain("name: 120");
    expect(src("components/sales/SaleForm.tsx")).toContain("maxLength={SALE_LIMITS.noteMax}");
    expect(src("components/sales/EditSaleModal.tsx")).toContain("maxLength={SALE_LIMITS.noteMax}");
    expect(src("components/returns/ReturnModal.tsx")).toContain("maxLength={REASON_MAX}");
    expect(src("components/sales/SalesFilters.tsx")).toContain("maxLength={200}");
  });
  it("no hard-coded 'Original' string in the edit-sale modal; no alert for date errors", () => {
    expect(src("components/sales/EditSaleModal.tsx")).not.toContain("القيمة الأصلية");
    expect(src("components/sales/SaleForm.tsx")).not.toContain("alert(t.errors.invalidDate)");
    expect(src("components/sales/SaleForm.tsx")).not.toContain("alert(t.errors.futureDate)");
  });
  it("sales filters flag from > to inline", () => {
    expect(src("components/sales/SalesFilters.tsx")).toContain("isRangeInverted(customFrom, customTo)");
  });
});
