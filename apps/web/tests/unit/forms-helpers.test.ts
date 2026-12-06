// Web form helpers (input-validation pass): number fields, messages, server
// field-error mapping, dates, digit codes, phones, submit lock, NumberInput.
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import en from "@matgary/i18n/en";
import ar from "@matgary/i18n/ar";
import {
  MONEY_STORAGE_MAX,
  numberFieldValue,
  numberInputAttrs,
  numberToField,
  parseNumberField,
  sanitizeNumberField,
} from "@/lib/forms/number-field";
import { numberErrorText, textErrorText, validationText } from "@/lib/forms/messages";
import {
  ApiError,
  apiErrorMessage,
  apiFieldErrors,
  apiFieldIssues,
  isValidationBody,
  validationMessageOf,
} from "@/lib/forms/api-error";
import { isDateOnly, isMonthOnly, isRangeInverted, localDateString, localToday } from "@/lib/forms/dates";
import { digitCodeTyping, recoveryCodeTyping } from "@/lib/forms/codes";
import { emailIssue, phoneIssue } from "@/lib/forms/phone";
import { createSubmitLock } from "@/lib/forms/submit-lock";
import { NumberInput } from "@/components/ui/NumberInput";
import { DictionaryProvider } from "@/components/i18n/DictionaryProvider";
import type { Dictionary } from "@/lib/i18n/get-dictionary";

const money = { kind: "money" } as const;
const int = { kind: "integer" } as const;
const pct = { kind: "percent" } as const;

describe("parseNumberField — money", () => {
  it("accepts Arabic-Indic, Persian digits and the Arabic decimal separator", () => {
    expect(numberFieldValue("١٢٫٥٠", money)).toBe(12.5);
    expect(numberFieldValue("۱۲۳", money)).toBe(123);
    expect(numberFieldValue("٥٠٠", money)).toBe(500);
  });
  it("decimal comma vs thousands separator", () => {
    expect(numberFieldValue("12,5", money)).toBe(12.5);
    expect(numberFieldValue("1,234", money)).toBe(1234);
    expect(numberFieldValue("1,234.50", money)).toBe(1234.5);
    expect(parseNumberField("1,2,3", money)).toEqual({ ok: false, error: "NOT_A_NUMBER" });
  });
  it("rejects >2 decimals instead of rounding", () => {
    expect(parseNumberField("12.345", money)).toMatchObject({ ok: false, error: "TOO_MANY_DECIMALS", decimals: 2 });
  });
  it("rejects negative unless the field is signed", () => {
    expect(parseNumberField("-5", money)).toMatchObject({ ok: false, error: "NEGATIVE" });
    expect(numberFieldValue("-5", { kind: "money", allowNegative: true })).toBe(-5);
  });
  it("empty / whitespace → REQUIRED, or null when optional", () => {
    expect(parseNumberField("", money)).toMatchObject({ ok: false, error: "REQUIRED" });
    expect(parseNumberField("   ", money)).toMatchObject({ ok: false, error: "REQUIRED" });
    expect(parseNumberField("", { kind: "money", optional: true })).toEqual({ ok: true, value: null });
  });
  it("junk is an error, never 0", () => {
    expect(parseNumberField("abc", money)).toMatchObject({ ok: false, error: "NOT_A_NUMBER" });
    expect(parseNumberField("1.2.3", money)).toMatchObject({ ok: false, error: "NOT_A_NUMBER" });
  });
  it("storage ceiling and business minimum", () => {
    expect(parseNumberField("99999999999", money)).toMatchObject({ ok: false, error: "TOO_LARGE", max: MONEY_STORAGE_MAX });
    expect(parseNumberField("0", { kind: "money", min: 0.01 })).toMatchObject({ ok: false, error: "TOO_SMALL" });
    expect(numberFieldValue("0", money)).toBe(0);
  });
});

describe("parseNumberField — integer / percent", () => {
  it("integer given decimals → NOT_INTEGER (never truncated)", () => {
    expect(parseNumberField("2.7", int)).toMatchObject({ ok: false, error: "NOT_INTEGER" });
    expect(numberFieldValue("٣", int)).toBe(3);
  });
  it("percent > 100 rejected, 0–100 with 2 dp accepted", () => {
    expect(parseNumberField("101", pct)).toMatchObject({ ok: false, error: "TOO_LARGE", max: 100 });
    expect(numberFieldValue("12.5", pct)).toBe(12.5);
    expect(parseNumberField("-1", pct)).toMatchObject({ ok: false, error: "NEGATIVE" });
  });
  it("signed integer delta", () => {
    expect(numberFieldValue("-٣", { kind: "integer", allowNegative: true })).toBe(-3);
    expect(numberFieldValue("+4", { kind: "integer", allowNegative: true })).toBe(4);
  });
});

describe("sanitizeNumberField / attrs", () => {
  it("folds digits while typing and keeps separators so the parser can flag them", () => {
    expect(sanitizeNumberField("١٢٫٥", money)).toBe("12.5");
    expect(sanitizeNumberField("3.5", int)).toBe("3.5");
    expect(sanitizeNumberField("-3", int)).toBe("3");
    expect(sanitizeNumberField("−3", { kind: "integer", allowNegative: true })).toBe("-3");
    expect(sanitizeNumberField("12 EGP", money)).toBe("12");
  });
  it("keypads: decimal for money, numeric for integers, text (has minus) for signed", () => {
    expect(numberInputAttrs(money)).toMatchObject({ type: "text", inputMode: "decimal", dir: "ltr" });
    expect(numberInputAttrs(int).inputMode).toBe("numeric");
    expect(numberInputAttrs({ kind: "integer", allowNegative: true }).inputMode).toBe("text");
  });
  it("numberToField renders plain Latin", () => {
    expect(numberToField(12.5)).toBe("12.5");
    expect(numberToField(null)).toBe("");
    expect(numberToField(NaN)).toBe("");
  });
});

describe("messages", () => {
  it("localises codes with placeholders in both languages", () => {
    expect(validationText({ code: "TOO_LARGE", max: 100 }, en, "en")).toBe("The maximum is 100");
    expect(validationText({ code: "TOO_MANY_DECIMALS", decimals: 2 }, ar, "ar")).toContain("2");
    expect(validationText({ code: "NOPE" }, en, "en")).toBe(en.common.validation.INVALID);
    expect(numberErrorText(parseNumberField("x", money), en, "en")).toBe(en.common.validation.NOT_A_NUMBER);
    expect(numberErrorText(parseNumberField("5", money), en, "en")).toBeUndefined();
  });
  it("text length errors (overlong / too short / required)", () => {
    expect(textErrorText("a".repeat(201), { max: 200 }, en, "en")).toBe("Maximum 200 characters");
    expect(textErrorText("a", { min: 2 }, en, "en")).toBe("Enter at least 2 characters");
    expect(textErrorText("  ", { required: true }, en, "en")).toBe(en.common.validation.REQUIRED);
    expect(textErrorText("ok", { max: 5, min: 2 }, en, "en")).toBeUndefined();
  });
});

describe("server error contract → form", () => {
  const body = {
    error: "VALIDATION_ERROR",
    message: "Use at most 2 digits after the decimal point",
    fields: [
      { path: "price", code: "TOO_MANY_DECIMALS", decimals: 2 },
      { path: "lines.0.quantity", code: "NOT_INTEGER" },
      { path: "price", code: "TOO_LARGE", max: 5 },
      { bogus: true },
    ],
  };
  it("shows the localised message instead of the raw code", () => {
    expect(isValidationBody(body)).toBe(true);
    expect(apiErrorMessage(body, "fallback")).toBe(body.message);
    expect(apiErrorMessage({ error: "INVALID_JSON", message: "bad json" }, "x")).toBe("bad json");
    expect(apiErrorMessage({ error: "VALIDATION_ERROR" }, "fallback")).toBe("fallback");
  });
  it("legacy shapes keep working", () => {
    expect(apiErrorMessage({ error: "Price must be ≥ 0" }, "fallback")).toBe("Price must be ≥ 0");
    expect(apiErrorMessage({ error: "SKU_TAKEN" }, "fallback", (c) => (c === "SKU_TAKEN" ? "taken" : undefined))).toBe("taken");
    expect(apiErrorMessage({ error: "OTHER" }, "fallback", () => undefined)).toBe("fallback");
    expect(apiErrorMessage(null, "fallback")).toBe("fallback");
    // Coded routes that now also send message + fields (INVALID_BODY, INVALID_PRICE…)
    const coded = { error: "INVALID_BODY", message: "Enter a whole number", fields: [{ path: "days", code: "NOT_INTEGER" }] };
    expect(apiErrorMessage(coded, "fallback")).toBe("Enter a whole number");
    expect(apiErrorMessage(coded, "fallback", () => undefined)).toBe("Enter a whole number");
    expect(apiErrorMessage(coded, "fallback", (c) => (c === "INVALID_BODY" ? "feature text" : undefined))).toBe("feature text");
    expect(validationMessageOf(coded)).toBe("Enter a whole number");
    expect(validationMessageOf({ error: "X", message: "m" })).toBeUndefined();
    expect(apiErrorMessage("<html>", "fallback")).toBe("fallback");
  });
  it("maps fields by path (first issue wins) with optional renaming", () => {
    expect(apiFieldIssues(body)).toHaveLength(3);
    const f = apiFieldErrors(body, en, "en");
    expect(f.price).toBe("Use at most 2 digits after the decimal point");
    expect(f["lines.0.quantity"]).toBe("Enter a whole number");
    const g = apiFieldErrors(body, en, "en", (p) => (p.startsWith("lines.") ? "qty" : null));
    expect(g).toEqual({ qty: "Enter a whole number" });
  });
  it("ApiError carries message, code and fields", () => {
    const e = new ApiError(400, body);
    expect(e.message).toBe(body.message);
    expect(e.code).toBe("VALIDATION_ERROR");
    expect(e.fields[0].path).toBe("price");
    expect(new ApiError(500, {}).message).toBe("HTTP 500");
  });
});

describe("dates", () => {
  it("local today is the device's calendar day, not the UTC day", () => {
    // 00:30 local on 7 Dec — in UTC+2 that is still 6 Dec UTC.
    const d = new Date(2026, 11, 7, 0, 30);
    expect(localToday(d)).toBe("2026-12-07");
    expect(localDateString(new Date(2026, 0, 5))).toBe("2026-01-05");
  });
  it("validates real calendar days and months", () => {
    expect(isDateOnly("2026-02-28")).toBe(true);
    expect(isDateOnly("2026-02-30")).toBe(false);
    expect(isDateOnly("2026-13-01")).toBe(false);
    expect(isDateOnly("2028-02-29")).toBe(true);
    expect(isDateOnly("26-1-1")).toBe(false);
    expect(isMonthOnly("2026-13")).toBe(false);
    expect(isMonthOnly("2026-12")).toBe(true);
  });
  it("from ≤ to", () => {
    expect(isRangeInverted("2026-12-07", "2026-12-01")).toBe(true);
    expect(isRangeInverted("2026-12-01", "2026-12-01")).toBe(false);
    expect(isRangeInverted("", "2026-12-01")).toBe(false);
  });
});

describe("codes / phones / emails", () => {
  it("OTP/TOTP: Arabic and Persian digits folded, nothing deleted, capped", () => {
    expect(digitCodeTyping("١٢٣ ٤٥٦", 6)).toBe("123456");
    expect(digitCodeTyping("۱۲۳۴۵۶۷", 6)).toBe("123456");
    expect(recoveryCodeTyping("AB12C-٣D4E5")).toBe("ab12c-3d4e5");
  });
  it("Egyptian phones", () => {
    expect(phoneIssue("01001234567")).toBeNull();
    expect(phoneIssue("٠١٠٠١٢٣٤٥٦٧")).toBeNull();
    expect(phoneIssue("0100")).toBe("INVALID_PHONE");
    expect(phoneIssue("")).toBeNull();
    expect(phoneIssue("", { required: true })).toBe("REQUIRED");
    expect(phoneIssue("0223456789", { landline: true })).toBeNull();
    expect(phoneIssue("0223456789")).toBe("INVALID_PHONE");
  });
  it("emails", () => {
    expect(emailIssue("a@b.co")).toBeNull();
    expect(emailIssue("a@b")).toBe("INVALID_EMAIL");
    expect(emailIssue("")).toBeNull();
  });
});

describe("duplicate submit", () => {
  it("a second run while the first is pending is skipped", async () => {
    const states: boolean[] = [];
    const lock = createSubmitLock((p) => states.push(p));
    let calls = 0;
    let release!: () => void;
    const first = lock.run(() => new Promise<string>((r) => { calls++; release = () => r("done"); }));
    const second = await lock.run(async () => { calls++; return "dup"; });
    expect(second).toBeUndefined();
    expect(lock.isLocked()).toBe(true);
    release();
    expect(await first).toBe("done");
    expect(calls).toBe(1);
    expect(lock.isLocked()).toBe(false);
    expect(states).toEqual([true, false]);
    // A failed run releases the lock too.
    await expect(lock.run(async () => { throw new Error("x"); })).rejects.toThrow("x");
    expect(await lock.run(async () => "again")).toBe("again");
  });
});

describe("<NumberInput>", () => {
  const render = (props: Record<string, unknown>) =>
    renderToStaticMarkup(
      createElement(
        DictionaryProvider,
        { locale: "en", dict: en as unknown as Dictionary } as Parameters<typeof DictionaryProvider>[0],
        createElement(NumberInput, { value: "", onValueChange: () => {}, spec: money, ...props } as never),
      ),
    );
  it("is a text input with the decimal keypad, LTR, maxLength — never type=number", () => {
    const html = render({ value: "12.5" });
    expect(html).toContain('type="text"');
    expect(html).toContain('inputMode="decimal"');
    expect(html).toContain('dir="ltr"');
    expect(html).toContain('maxLength="24"');
    expect(html).not.toContain('type="number"');
    expect(html).not.toContain("role=\"alert\"");
  });
  it("shows the localised parse error when asked (submit attempted)", () => {
    const html = render({ value: "12.345", showError: true });
    expect(html).toContain("Use at most 2 digits after the decimal point");
    expect(html).toContain('aria-invalid="true"');
  });
  it("an explicit (server/business) error wins", () => {
    expect(render({ value: "5", error: "Too much" })).toContain("Too much");
  });
});
