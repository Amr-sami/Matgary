// Input-validation pass — web settings, auth and admin forms (inventory
// sections 10, 11, 13). Pure field rules + source checks (node env).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import en from "@matgary/i18n/en";
import { parseNumberField, numberFieldValue } from "@/lib/forms/number-field";
import { apiErrorMessage } from "@/lib/forms/api-error";
import { createSubmitLock } from "@/lib/forms/submit-lock";
import { digitCodeTyping } from "@/lib/forms/codes";
import { EGP_PER_POINT_SPEC, POINTS_PER_EGP_SPEC, SETTINGS_TEXT_MAX } from "@/components/settings/settings-fields";
import { cleanDigestExtra, digestExtraIssues, DIGEST_LIMITS } from "@/components/settings/digest-fields";
import { referencePrefixTyping } from "@/components/settings/ReceiptCustomisationCard";
import { PLAN_PRICE_SPEC, PLAN_SORT_SPEC, planDraftValid } from "@/app/admin/plans/PlansEditorClient";
import { TRIAL_DAYS_SPEC } from "@/components/admin/trial-fields";
import { adminDraftIssues } from "@/app/admin/admins/AdminsClient";
import { NumberInput } from "@/components/ui/NumberInput";
import { DictionaryProvider } from "@/components/i18n/DictionaryProvider";
import type { Dictionary } from "@/lib/i18n/get-dictionary";

const root = path.resolve(__dirname, "../..");
const src = (p: string) => readFileSync(path.join(root, p), "utf8");

describe("settings › loyalty rates (0–100 / 0–1000, ≤ 2 dp)", () => {
  it("Arabic-Indic / Persian digits and ٫ are accepted", () => {
    expect(numberFieldValue("٢٫٥", POINTS_PER_EGP_SPEC)).toBe(2.5);
    expect(numberFieldValue("۱۰", EGP_PER_POINT_SPEC)).toBe(10);
  });
  it("decimal comma vs thousands", () => {
    expect(numberFieldValue("0,5", POINTS_PER_EGP_SPEC)).toBe(0.5);
    expect(parseNumberField("1,000", POINTS_PER_EGP_SPEC)).toMatchObject({ ok: false, error: "TOO_LARGE", max: 100 });
    expect(numberFieldValue("1,000", EGP_PER_POINT_SPEC)).toBe(1000);
  });
  it(">2 dp, negative, empty, whitespace, junk are errors (never 0)", () => {
    expect(parseNumberField("0.0125", POINTS_PER_EGP_SPEC)).toEqual({ ok: true, value: 0.0125 }); // server allows 4 dp
    expect(parseNumberField("0.00125", POINTS_PER_EGP_SPEC)).toMatchObject({ ok: false, error: "TOO_MANY_DECIMALS", decimals: 4 });
    expect(parseNumberField("-1", POINTS_PER_EGP_SPEC)).toMatchObject({ ok: false, error: "NEGATIVE" });
    expect(parseNumberField("", POINTS_PER_EGP_SPEC)).toMatchObject({ ok: false, error: "REQUIRED" });
    expect(parseNumberField("  ", EGP_PER_POINT_SPEC)).toMatchObject({ ok: false, error: "REQUIRED" });
    expect(parseNumberField("abc", EGP_PER_POINT_SPEC)).toMatchObject({ ok: false, error: "NOT_A_NUMBER" });
  });
  it("ceilings mirror the server (and api-client constants)", () => {
    expect(parseNumberField("100.01", POINTS_PER_EGP_SPEC)).toMatchObject({ ok: false, error: "TOO_LARGE" });
    expect(numberFieldValue("100", POINTS_PER_EGP_SPEC)).toBe(100);
    expect(parseNumberField("1001", EGP_PER_POINT_SPEC)).toMatchObject({ ok: false, error: "TOO_LARGE", max: 1000 });
    expect(numberFieldValue("0", EGP_PER_POINT_SPEC)).toBe(0);
  });
  it("settings page has no type=number and caps every text field at the server max", () => {
    const s = src("app/settings/page.tsx");
    expect(s).not.toMatch(/type="number"/);
    expect(s).not.toMatch(/Number\(e\.target\.value\) \|\| 0/);
    for (const k of Object.keys(SETTINGS_TEXT_MAX)) expect(s).toContain(`SETTINGS_TEXT_MAX.${k}`);
    expect(s).toContain("maxLength={SHOP_NAME_MAX}");
    expect(s).toContain("maxLength={SHOP_PHONE_MAX}");
    expect(SETTINGS_TEXT_MAX).toMatchObject({ messageTemplate: 2000, greenApiToken: 200, whatsappCloudToken: 500 });
  });
});

describe("settings › receipt reference prefix", () => {
  it("folds Arabic digits instead of deleting them, keeps [A-Z0-9-], ≤ 8", () => {
    expect(referencePrefixTyping("ab-١٢")).toBe("AB-12");
    expect(referencePrefixTyping("متجر۳")).toBe("3");
    expect(referencePrefixTyping("ABCDEFGHIJ")).toBe("ABCDEFGH");
  });
});

describe("settings › digest recipients", () => {
  it("invalid email, empty name and overlong text are flagged", () => {
    expect(digestExtraIssues({ name: "", phone: "", email: "x@y" })).toEqual({ name: "REQUIRED", email: "INVALID_EMAIL" });
    expect(digestExtraIssues({ name: "a".repeat(101) })).toEqual({ name: "TOO_LONG" });
    expect(digestExtraIssues({ name: "Ali", phone: "0".repeat(41) })).toEqual({ phone: "TOO_LONG" });
    expect(digestExtraIssues({ name: "Ali", phone: "01001234567", email: "a@b.co" })).toEqual({});
  });
  it("blank phone/email are sent as null (an empty email string is a server 400)", () => {
    expect(cleanDigestExtra({ name: " Ali ", phone: " ", email: "" })).toMatchObject({ name: "Ali", phone: null, email: null });
    expect(DIGEST_LIMITS).toMatchObject({ ownerPhone: 40, name: 100 });
  });
  it("digest page shows the server message for VALIDATION_ERROR, generic otherwise", () => {
    const generic = "تعذر الحفظ";
    const body = { error: "VALIDATION_ERROR", message: "Enter a valid email address", fields: [{ path: "extraRecipients.0.email", code: "INVALID_EMAIL" }] };
    expect(apiErrorMessage(body, generic, () => generic)).toBe("Enter a valid email address");
    expect(apiErrorMessage({ error: "Forbidden" }, generic, () => generic)).toBe(generic);
    expect(src("app/settings/digest/page.tsx")).toContain("apiErrorMessage(body, t.errorToast");
  });
});

describe("auth › codes", () => {
  it("TOTP typed on an Arabic keypad is folded, not deleted", () => {
    expect(digitCodeTyping("١٢٣٤٥٦", 6)).toBe("123456");
    expect(digitCodeTyping("۱۲۳ ۴۵۶", 6)).toBe("123456");
    expect(digitCodeTyping("12a3-45678", 6)).toBe("123456");
  });
  it("every web OTP input folds digits and is capped at 6", () => {
    for (const f of [
      "app/[lang]/(auth)/login/page.tsx",
      "app/account/security/page.tsx",
      "app/admin/login/page.tsx",
      "app/admin/account/mfa/MfaEnrollForm.tsx",
    ]) {
      const s = src(f);
      expect(s, f).toContain("digitCodeTyping(e.target.value, 6)");
      expect(s, f).not.toMatch(/maxLength=\{10\}/);
    }
  });
  it("auth text inputs carry the server maxima", () => {
    const signup = src("app/[lang]/(auth)/signup/page.tsx");
    expect(signup).toContain("maxLength={80}"); // storeName
    expect(signup.match(/maxLength=\{128\}/g)?.length).toBe(2);
    expect(src("app/[lang]/(auth)/forgot-password/page.tsx")).toContain("maxLength={200}");
    expect(src("app/[lang]/(auth)/reset-password/page.tsx").match(/maxLength=\{128\}/g)?.length).toBe(2);
    expect(src("app/account/change-password/page.tsx").match(/maxLength=\{128\}/g)?.length).toBe(3);
    expect(src("app/account/security/page.tsx")).toContain("maxLength={80}"); // delete-confirm slug
  });
});

describe("admin › plans", () => {
  const draft = { labelAr: "أساسي", labelEn: "Basic", taglineAr: "x", taglineEn: "x", featuresAr: ["a"], featuresEn: ["a"] };
  it("price/sort are integers within the server range (no Number(v)||0)", () => {
    expect(numberFieldValue("٤٩٩", PLAN_PRICE_SPEC)).toBe(499);
    expect(parseNumberField("499.5", PLAN_PRICE_SPEC)).toMatchObject({ ok: false, error: "NOT_INTEGER" });
    expect(parseNumberField("100000", PLAN_PRICE_SPEC)).toMatchObject({ ok: false, error: "TOO_LARGE", max: 99999 });
    expect(parseNumberField("", PLAN_PRICE_SPEC)).toMatchObject({ ok: false, error: "REQUIRED" });
    expect(parseNumberField("1000", PLAN_SORT_SPEC)).toMatchObject({ ok: false, error: "TOO_LARGE", max: 999 });
    expect(src("app/admin/plans/PlansEditorClient.tsx")).not.toMatch(/Number\(v\) \|\| 0|type="number"/);
  });
  it("the draft is blocked on invalid numbers, overlong text or empty features", () => {
    expect(planDraftValid(draft, "499", "1")).toBe(true);
    expect(planDraftValid(draft, "abc", "1")).toBe(false);
    expect(planDraftValid(draft, "499", "-1")).toBe(false);
    expect(planDraftValid({ ...draft, labelEn: "x".repeat(81) }, "499", "1")).toBe(false);
    expect(planDraftValid({ ...draft, featuresEn: ["a", " "] }, "499", "1")).toBe(false);
    expect(planDraftValid({ ...draft, featuresAr: Array(16).fill("f") }, "499", "1")).toBe(false);
  });
  it("renders the integer error inline", () => {
    const html = renderToStaticMarkup(
      createElement(
        DictionaryProvider,
        { locale: "en", dict: en as unknown as Dictionary } as Parameters<typeof DictionaryProvider>[0],
        createElement(NumberInput, { value: "1.5", onValueChange: () => {}, spec: PLAN_PRICE_SPEC, showError: true } as never),
      ),
    );
    expect(html).toContain('inputMode="numeric"');
    expect(html).toContain(en.common.validation.NOT_INTEGER);
  });
});

describe("admin › trials, admins, broadcasts", () => {
  it("trial days are an integer 1–90, Arabic digits ok", () => {
    expect(numberFieldValue("١٤", TRIAL_DAYS_SPEC)).toBe(14);
    expect(parseNumberField("0", TRIAL_DAYS_SPEC)).toMatchObject({ ok: false, error: "TOO_SMALL", min: 1 });
    expect(parseNumberField("91", TRIAL_DAYS_SPEC)).toMatchObject({ ok: false, error: "TOO_LARGE", max: 90 });
    expect(parseNumberField("1.5", TRIAL_DAYS_SPEC)).toMatchObject({ ok: false, error: "NOT_INTEGER" });
    for (const f of ["components/admin/EnableTrialModal.tsx", "components/admin/ExtendTrialModal.tsx"]) {
      expect(src(f), f).not.toContain('type="number"');
    }
  });
  it("new admin: invalid email / empty name blocked client-side", () => {
    expect(adminDraftIssues("ops@storo", "Ops")).toEqual({ email: "INVALID_EMAIL", name: null });
    expect(adminDraftIssues("", " ")).toEqual({ email: "REQUIRED", name: "REQUIRED" });
    expect(adminDraftIssues("ops@storo.app", "Ops")).toEqual({ email: null, name: null });
  });
  it("broadcast text is capped (title 120, body 1000) and validation bodies show the server message", () => {
    const s = src("app/admin/broadcasts/BroadcastsClient.tsx");
    expect(s).toContain("BROADCAST_LIMITS = { title: 120, body: 1000 }");
    expect(s.match(/maxLength=\{BROADCAST_LIMITS\./g)?.length).toBe(4);
    expect(s).toContain("isValidationBody(body)");
  });
});

describe("duplicate submit", () => {
  it("the lock drops a second save while the first is in flight", async () => {
    const lock = createSubmitLock();
    let n = 0;
    let done!: () => void;
    const first = lock.run(() => new Promise<void>((r) => { n++; done = r; }));
    await lock.run(async () => { n++; });
    done();
    await first;
    expect(n).toBe(1);
  });
  it("create/save/confirm handlers in this area are guarded", () => {
    const guarded: Record<string, RegExp> = {
      "app/settings/page.tsx": /saveLock\.run/,
      "app/settings/digest/page.tsx": /saveLock\.run/,
      "components/whatsapp/ThreadView.tsx": /sendLock\.run/,
      "app/[lang]/(auth)/login/page.tsx": /submitLock\.run/,
      "app/[lang]/(auth)/forgot-password/page.tsx": /submitLock\.run/,
      "app/[lang]/(auth)/reset-password/page.tsx": /submitLock\.run/,
      "app/[lang]/(auth)/signup/page.tsx": /if \(isPending\) return;/,
      "app/account/change-password/page.tsx": /if \(isPending\) return;/,
      "app/admin/plans/PlansEditorClient.tsx": /if \(saving \|\| !valid\) return;/,
      "components/admin/EnableTrialModal.tsx": /if \(submitting\) return;/,
      "components/admin/ExtendTrialModal.tsx": /if \(submitting\) return;/,
      "components/admin/SuspendTenantModal.tsx": /if \(submitting\) return;/,
      "app/admin/broadcasts/BroadcastsClient.tsx": /if \(submitting\) return;/,
      "app/admin/admins/AdminsClient.tsx": /if \(submitting\) return;/,
      "app/admin/login/page.tsx": /if \(submitting\) return;/,
      "app/admin/account/mfa/MfaEnrollForm.tsx": /if \(busy\) return;/,
      "app/admin/account/AccountForm.tsx": /if \(!dirty \|\| saving\) return;/,
      "app/admin/account/password/PasswordRotateForm.tsx": /if \(saving\) return;/,
    };
    for (const [f, re] of Object.entries(guarded)) expect(src(f), f).toMatch(re);
  });
});
