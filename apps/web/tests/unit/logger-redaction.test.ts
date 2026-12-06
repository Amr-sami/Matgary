/** Informational audit item — logger redaction covers tokens, passwords,
 *  OTPs, secrets, auth headers, cookies, API keys, national ids, and masks
 *  phone numbers to the last 4 digits. */
import { describe, expect, it } from "vitest";
import { __sanitiseForTests as sanitise } from "@/lib/logger";

describe("logger sanitiser", () => {
  it.each([
    "token", "accessToken", "refresh_token", "greenApiToken", "whatsappCloudToken", "pushToken",
    "secret", "cronSecret", "CLIENT_SECRET", "password", "newPassword", "passwordHash",
    "otp", "otpCode", "totpSecret", "recoveryCodes", "Authorization", "cookie", "Set-Cookie",
    "apiKey", "X-Api-Key", "GEMINI_API_KEY", "privateKey", "nationalId", "national_id_number", "iban", "cardNumber",
  ])("redacts %s", (k) => {
    const out = sanitise({ [k]: "s3cr3t-value-1234567" }) as Record<string, unknown>;
    expect(out[k]).toBe("[redacted]");
  });

  it("redacts nested objects / arrays under a sensitive key", () => {
    const out = sanitise({ meta: { headers: { authorization: "Bearer abc", cookie: ["a=b"] } } });
    expect(JSON.stringify(out)).not.toContain("abc");
    expect(JSON.stringify(out)).not.toContain("a=b");
  });

  it("keeps counters and flags", () => {
    expect(sanitise({ inputTokens: 120, tokenCount: 3, hasToken: true, token: 5 })).toEqual({
      inputTokens: 120,
      tokenCount: 3,
      hasToken: true,
      token: 5,
    });
  });

  it("masks phones to the last 4 digits", () => {
    expect(sanitise({ customerPhone: "+201012345678", phone: "01012345678", phoneNumberId: "1234567890" })).toEqual({
      customerPhone: "***5678",
      phone: "***5678",
      phoneNumberId: "1234567890",
    });
  });

  it("strips drizzle bound params from Error messages", () => {
    const out = sanitise({ err: new Error("Failed query: insert into x values ($1)\nparams: +201012345678") });
    expect(JSON.stringify(out)).not.toContain("5678");
  });
});
