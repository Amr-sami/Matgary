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

// Second review (Info): secrets / PII inside STRING values.
describe("logger sanitiser — string values (err.message logged as a string)", () => {
  it("strips drizzle bound params from a plain string, not only from Error objects", () => {
    const out = sanitise({ event: "x", reason: 'Failed query: insert into "customers" ("phone") values ($1)\nparams: +201012345678,Ahmed' }) as Record<string, string>;
    expect(out.reason).toContain("params: [redacted]");
    expect(out.reason).not.toContain("Ahmed");
    expect(out.reason).not.toContain("201012345678");
  });

  it("masks phones, e-mails, bearer tokens, JWTs and query-string secrets inside strings", () => {
    const msg =
      "send to +201012345678 / 01112345678 / 201551234567@c.us failed for owner@example.com; " +
      "auth Bearer abc.def-ghi; jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1In0.sig-part; url https://x.test/cb?token=SECRETVALUE&ok=1&password=hunter2";
    const out = sanitise({ event: "x", reason: msg }) as Record<string, string>;
    for (const leak of ["201012345678", "01112345678", "201551234567", "owner@", "abc.def-ghi", "eyJhbGciOiJIUzI1NiJ9", "SECRETVALUE", "hunter2"]) {
      expect(out.reason).not.toContain(leak);
    }
    expect(out.reason).toContain("***5678");
    expect(out.reason).toContain("***@example.com");
    expect(out.reason).toContain("ok=1");
  });

  it("Error messages get the same scrubbing", () => {
    const out = sanitise({ event: "x", err: new Error("401 for Bearer tok123 calling 01012345678") }) as { err: { message: string } };
    expect(out.err.message).not.toContain("tok123");
    expect(out.err.message).toContain("***5678");
  });

  it("leaves ids, references, timestamps and counts alone", () => {
    const ref = "084da9a0-ea54-42af-a370-d191c6511e1e_m1_1796593817382";
    const v = {
      event: "x",
      ref,
      id: "00000000-0000-4000-8000-123456789012",
      at: "2026-12-06T22:09:37Z",
      note: "status code=500 after 1796593817382 ms",
      n: 12,
    };
    expect(sanitise(v)).toEqual(v);
  });

  it("masks WhatsApp addressing keys (to / chatId / waId)", () => {
    expect(sanitise({ to: "+201012345678", chatId: "201012345678@c.us", waId: "201012345678" })).toEqual({
      to: "***5678",
      chatId: "***5678",
      waId: "***5678",
    });
  });
});
