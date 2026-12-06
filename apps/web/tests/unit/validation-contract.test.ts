import { describe, expect, it } from "vitest";
import { z } from "zod";
import { zDateOnly, zInt, zMoney, zPercent, zText, MONEY_STORAGE_MAX } from "@/lib/validation/schemas";
import { fieldErrors, parseJsonBody, validationMessage } from "@/lib/api/validation";

const schema = z.object({
  price: zMoney({ max: 1_000_000 }),
  qty: zInt({ min: 1 }),
  pct: zPercent(),
  name: zText(10, 1),
  day: zDateOnly.optional(),
});

function req(body: string, cookie?: string) {
  return new Request("http://x/api", { method: "POST", body, headers: cookie ? { cookie } : {} });
}

describe("shared zod schemas (input-validation pass)", () => {
  it("accept Arabic-Indic / Persian digits and output numbers", () => {
    const r = schema.parse({ price: "١٢٫٥٠", qty: "۳", pct: 10, name: " Ali ", day: "2026-02-28" });
    expect(r).toEqual({ price: 12.5, qty: 3, pct: 10, name: "Ali", day: "2026-02-28" });
  });

  it("reject with stable codes, never rounding or truncating", () => {
    const r = schema.safeParse({ price: 12.345, qty: 1.5, pct: 101, name: "", day: "2026-02-30" });
    expect(r.success).toBe(false);
    const errs = fieldErrors(r.error!);
    expect(errs).toEqual(
      expect.arrayContaining([
        { path: "price", code: "TOO_MANY_DECIMALS", decimals: 2 },
        { path: "qty", code: "NOT_INTEGER" },
        { path: "pct", code: "TOO_LARGE", max: 100 },
        { path: "name", code: "REQUIRED", min: 1 },
        { path: "day", code: "INVALID_DATE" },
      ]),
    );
  });

  it("missing fields are REQUIRED; storage ceiling applies without a max", () => {
    const r = z.object({ a: zMoney() }).safeParse({});
    expect(fieldErrors(r.error!)).toEqual([{ path: "a", code: "REQUIRED" }]);
    const big = z.object({ a: zMoney() }).safeParse({ a: 1e11 });
    expect(fieldErrors(big.error!)).toEqual([{ path: "a", code: "TOO_LARGE", max: MONEY_STORAGE_MAX }]);
  });

  it("junk strings are NOT_A_NUMBER (never coerced to 0)", () => {
    const r = z.object({ a: zMoney() }).safeParse({ a: "abc" });
    expect(fieldErrors(r.error!)).toEqual([{ path: "a", code: "NOT_A_NUMBER" }]);
  });
});

describe("validation error body", () => {
  it("400 VALIDATION_ERROR with field list and a localised message (ar default, en by cookie)", async () => {
    const ar = await parseJsonBody(req(JSON.stringify({ price: -1, qty: 1, pct: 0, name: "x" })), schema);
    expect(ar.ok).toBe(false);
    if (ar.ok) return;
    expect(ar.response.status).toBe(400);
    const body = await ar.response.json();
    expect(body.error).toBe("VALIDATION_ERROR");
    expect(body.fields).toEqual([{ path: "price", code: "NEGATIVE" }]);
    expect(body.message).toMatch(/[؀-ۿ]/);

    const en = await parseJsonBody(req(JSON.stringify({ price: 1, qty: 0, pct: 0, name: "x" }), "NEXT_LOCALE=en"), schema);
    if (en.ok) throw new Error("expected failure");
    expect((await en.response.json()).message).toBe("The minimum is 1");
  });

  it("invalid JSON → 400 INVALID_JSON without echoing input", async () => {
    const r = await parseJsonBody(req("{oops"), schema);
    if (r.ok) throw new Error("expected failure");
    const body = await r.response.json();
    expect(r.response.status).toBe(400);
    expect(body.error).toBe("INVALID_JSON");
    expect(JSON.stringify(body)).not.toContain("oops");
  });

  it("every code has ar and en text", () => {
    for (const code of ["REQUIRED", "NOT_A_NUMBER", "NEGATIVE", "NOT_INTEGER", "TOO_MANY_DECIMALS", "TOO_SMALL", "TOO_LARGE", "TOO_SHORT", "TOO_LONG", "INVALID_FORMAT", "INVALID_EMAIL", "INVALID_DATE", "INVALID_VALUE", "INVALID_PHONE", "TOO_MANY_ITEMS", "UNKNOWN_FIELD", "INVALID_JSON", "INVALID", "INVALID_TYPE"]) {
      for (const l of ["ar", "en"] as const) {
        const m = validationMessage({ code, min: 1, max: 2, decimals: 2 }, l);
        expect(m).not.toContain("common.validation");
        expect(m).not.toMatch(/\{(min|max|decimals)\}/);
      }
    }
  });
});
