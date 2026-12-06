// Input-validation pass — web inventory / products / counts / AI import cells
// (validation inventory §1, §2, AI import rows).
import { describe, expect, it, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import en from "@matgary/i18n/en";
import {
  ADD_PRODUCT_SPECS,
  EDIT_PRODUCT_SPECS,
  PRODUCT_TEXT_MAX,
  overlongTag,
  parseProductNumbers,
  splitTags,
} from "@/components/add-product/product-form";
import {
  applyPricePercent,
  bulkUpdateProducts,
  planPricePercent,
  PricePercentError,
  updateProduct,
} from "@/lib/api/products";
import { parseNumberField } from "@/lib/forms/number-field";
import { apiFieldErrors, ApiError } from "@/lib/forms/api-error";
import { inputToCell, parseImportCell } from "@/lib/ai-chat/state";
import { CountApiError, countFetch } from "@/components/inventory-count/shared";
import { priceFilterBound } from "@/components/inventory/InventoryFilters";
import { PRICE_PERCENT_SPEC } from "@/components/inventory/BulkActionsBar";

const ROOT = path.resolve(__dirname, "../..");
const src = (p: string) => readFileSync(path.join(ROOT, p), "utf8");

const draft = (o: Partial<Record<"price" | "costPrice" | "quantity" | "lowStockThreshold", string>> = {}) => ({
  price: "100",
  costPrice: "",
  quantity: "1",
  lowStockThreshold: "3",
  ...o,
});

describe("add / edit product number fields", () => {
  it("Arabic-Indic and Persian digits, ٫ and decimal comma are accepted", () => {
    const r = parseProductNumbers(draft({ price: "١٢٫٥٠", costPrice: "10,5", quantity: "۱۲", lowStockThreshold: "٣" }), ADD_PRODUCT_SPECS);
    expect(r).toEqual({ ok: true, values: { price: 12.5, costPrice: 10.5, quantity: 12, lowStockThreshold: 3 } });
  });
  it("thousands separator vs decimal comma", () => {
    expect(parseProductNumbers(draft({ price: "1,250" }), ADD_PRODUCT_SPECS)).toMatchObject({ ok: true, values: { price: 1250 } });
    expect(parseProductNumbers(draft({ price: "1,2,5" }), ADD_PRODUCT_SPECS)).toMatchObject({ ok: false, errors: { price: { error: "NOT_A_NUMBER" } } });
  });
  it("> 2 decimals, negative, junk, empty, whitespace are errors — never 0", () => {
    const bad = (price: string) => parseProductNumbers(draft({ price }), ADD_PRODUCT_SPECS);
    expect(bad("12.345")).toMatchObject({ ok: false, errors: { price: { error: "TOO_MANY_DECIMALS" } } });
    expect(bad("-5")).toMatchObject({ ok: false, errors: { price: { error: "NEGATIVE" } } });
    expect(bad("abc")).toMatchObject({ ok: false, errors: { price: { error: "NOT_A_NUMBER" } } });
    expect(bad("")).toMatchObject({ ok: false, errors: { price: { error: "REQUIRED" } } });
    expect(bad("   ")).toMatchObject({ ok: false, errors: { price: { error: "REQUIRED" } } });
  });
  it("storage ceiling (numeric(12,2)) is an inline error, not a 500", () => {
    expect(parseProductNumbers(draft({ price: "10000000000" }), ADD_PRODUCT_SPECS)).toMatchObject({ ok: false, errors: { price: { error: "TOO_LARGE" } } });
  });
  it("integer fields given decimals → NOT_INTEGER (not truncated)", () => {
    expect(parseProductNumbers(draft({ quantity: "1.5" }), ADD_PRODUCT_SPECS)).toMatchObject({ ok: false, errors: { quantity: { error: "NOT_INTEGER" } } });
    expect(parseProductNumbers(draft({ lowStockThreshold: "2.5" }), EDIT_PRODUCT_SPECS)).toMatchObject({ ok: false, errors: { lowStockThreshold: { error: "NOT_INTEGER" } } });
  });
  it("add keeps its stricter minimums (price ≥ 1, stock ≥ 1, threshold ≥ 1); edit follows the server for price/stock", () => {
    expect(parseProductNumbers(draft({ price: "0" }), ADD_PRODUCT_SPECS)).toMatchObject({ ok: false, errors: { price: { error: "TOO_SMALL", min: 1 } } });
    expect(parseProductNumbers(draft({ quantity: "0" }), ADD_PRODUCT_SPECS)).toMatchObject({ ok: false, errors: { quantity: { error: "TOO_SMALL" } } });
    expect(parseProductNumbers(draft({ price: "0", quantity: "0" }), EDIT_PRODUCT_SPECS)).toMatchObject({ ok: true, values: { price: 0, quantity: 0 } });
    expect(parseProductNumbers(draft({ lowStockThreshold: "0" }), EDIT_PRODUCT_SPECS)).toMatchObject({ ok: false });
  });
  it("a cleared cost is null (unknown), not a silent 0", () => {
    expect(parseProductNumbers(draft({ costPrice: "" }), EDIT_PRODUCT_SPECS)).toMatchObject({ ok: true, values: { costPrice: null } });
  });
  it("tags: ASCII and Arabic comma, per-tag 40-char limit", () => {
    expect(splitTags("a, b،c ,, ")).toEqual(["a", "b", "c"]);
    expect(overlongTag(`ok, ${"x".repeat(41)}`)).toBe("x".repeat(41));
    expect(overlongTag("x".repeat(40))).toBeNull();
  });
  it("text inputs carry the server maxima (name 200, brand 80, sku 80, location 120, supplier 120)", () => {
    expect(PRODUCT_TEXT_MAX).toMatchObject({ name: 200, brand: 80, sku: 80, location: 120, supplier: 120, tag: 40 });
    const step3 = src("components/add-product/Step3Details.tsx");
    for (const k of ["name", "brand", "sku", "location"]) expect(step3).toContain(`maxLength={PRODUCT_TEXT_MAX.${k}}`);
    const edit = src("components/inventory/EditProductModal.tsx");
    for (const k of ["name", "brand", "sku", "location", "supplier"]) expect(edit).toContain(`maxLength={PRODUCT_TEXT_MAX.${k}}`);
  });
});

describe("bulk percentage price change", () => {
  it("is exact to the piaster (no whole-EGP rounding)", () => {
    expect(applyPricePercent(12.35, 10)).toEqual({ ok: true, price: 13.59 }); // 13.585 → half-up
    expect(applyPricePercent(99.99, 15)).toEqual({ ok: true, price: 114.99 }); // 114.9885
    expect(applyPricePercent(100, -12.5)).toEqual({ ok: true, price: 87.5 });
    expect(applyPricePercent(0.1, 50)).toEqual({ ok: true, price: 0.15 });
    expect(applyPricePercent(250, -100)).toEqual({ ok: true, price: 0 });
  });
  it("refuses a negative result instead of flooring at 0", () => {
    expect(applyPricePercent(10, -100.01)).toEqual({ ok: false, reason: "NEGATIVE" });
  });
  it("refuses a result above the storage ceiling and > 2-dp percentages", () => {
    expect(applyPricePercent(9_000_000_000, 20)).toEqual({ ok: false, reason: "TOO_LARGE" });
    expect(applyPricePercent(10, 1.234)).toEqual({ ok: false, reason: "TOO_MANY_DECIMALS" });
    expect(applyPricePercent(10, NaN)).toEqual({ ok: false, reason: "NOT_A_NUMBER" });
  });
  it("plans the whole selection before any write (all-or-nothing)", async () => {
    const ps = [{ id: "a", price: 10 }, { id: "b", price: 9_999_999_999 }];
    expect(planPricePercent(ps, 10)).toEqual({ ok: false, reason: "TOO_LARGE", productId: "b" });
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(
      bulkUpdateProducts(ps.map((p) => ({ ...p, tags: [] })), { type: "pricePercent", value: 10 }),
    ).rejects.toBeInstanceOf(PricePercentError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("sends exact piaster prices", async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_u: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }));
    await bulkUpdateProducts([{ id: "a", price: 12.35, tags: [] }], { type: "pricePercent", value: 10 });
    expect(bodies).toEqual([{ price: 13.59 }]);
  });
  it("the % field is a signed 2-dp decimal with a −100 floor (Arabic digits, minus)", () => {
    expect(parseNumberField("-١٠٫٥", PRICE_PERCENT_SPEC)).toEqual({ ok: true, value: -10.5 });
    expect(parseNumberField("-101", PRICE_PERCENT_SPEC)).toMatchObject({ ok: false, error: "TOO_SMALL" });
    expect(parseNumberField("5.555", PRICE_PERCENT_SPEC)).toMatchObject({ ok: false, error: "TOO_MANY_DECIMALS" });
    expect(parseNumberField("x", PRICE_PERCENT_SPEC)).toMatchObject({ ok: false, error: "NOT_A_NUMBER" });
    const bar = src("components/inventory/BulkActionsBar.tsx");
    expect(bar).not.toContain('type="number"');
    expect(bar).toContain("maxLength={TAG_MAX}");
    expect(bar).toContain("planPricePercent(selected");
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("server field errors on product save", () => {
  it("updateProduct throws ApiError carrying the contract; fields map to inputs", async () => {
    const body = {
      error: "VALIDATION_ERROR",
      message: "Use at most 2 digits after the decimal point",
      fields: [{ path: "price", code: "TOO_MANY_DECIMALS", decimals: 2 }, { path: "tags.1", code: "TOO_LONG", max: 40 }],
    };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 400 })));
    const err = (await updateProduct("p", { price: 1 }).catch((e: unknown) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.message).toBe(body.message);
    expect(apiFieldErrors(err.body, en, "en", (p) => p.split(".")[0])).toEqual({
      price: "Use at most 2 digits after the decimal point",
      tags: "Maximum 40 characters",
    });
  });
});

describe("inventory filters / stock delta / counts", () => {
  it("price filter bounds use the shared parser; junk is ignored, not NaN", () => {
    expect(priceFilterBound("١٫٥")).toBe(1.5);
    expect(priceFilterBound("")).toBeNull();
    expect(priceFilterBound("abc")).toBeNull();
    const f = src("components/inventory/InventoryFilters.tsx");
    expect(f).not.toContain('type="number"');
    expect(f).toContain("priceRangeInverted");
  });
  it("stock delta: signed integer keypad with minus, no local digit parser", () => {
    const p = src("app/inventory/[id]/page.tsx");
    expect(p).toContain("numberInputAttrs(STOCK_DELTA_SPEC)");
    expect(p).toContain("allowNegative: true");
    expect(p).not.toContain('inputMode="numeric"');
    expect(p).not.toContain("٠١٢٣٤٥٦٧٨٩");
    const spec = { kind: "integer", allowNegative: true } as const;
    expect(parseNumberField("-۳", spec)).toEqual({ ok: true, value: -3 });
    expect(parseNumberField("+٤", spec)).toEqual({ ok: true, value: 4 });
    expect(parseNumberField("2.5", spec)).toMatchObject({ ok: false, error: "NOT_INTEGER" });
  });
  it("counted qty: Arabic digits folded (not deleted), max 1,000,000, no type=number", () => {
    const spec = { kind: "integer", min: 0, max: 1_000_000 } as const;
    expect(parseNumberField("٥", spec)).toEqual({ ok: true, value: 5 });
    expect(parseNumberField("1000001", spec)).toMatchObject({ ok: false, error: "TOO_LARGE", max: 1_000_000 });
    expect(parseNumberField("-1", spec)).toMatchObject({ ok: false, error: "NEGATIVE" });
    const p = src("app/inventory-count/[id]/page.tsx");
    expect(p).not.toContain('type="number"');
    expect(p).not.toContain("replace(/[^\\d]/g");
    expect(p).toContain("max: 1_000_000");
  });
  it("count API errors carry the server's localised validation message", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ error: "VALIDATION_ERROR", message: "Enter a whole number", fields: [] }), { status: 400 })));
    const err = (await countFetch("/x").catch((e: unknown) => e)) as CountApiError;
    expect(err).toBeInstanceOf(CountApiError);
    expect(err.code).toBe("VALIDATION_ERROR");
    expect(err.serverMessage).toBe("Enter a whole number");
  });
});

describe("AI import editable cells", () => {
  const int = { key: "q", label: "Q", type: "integer", editable: true, required: false } as const;
  const money = { ...int, type: "money" } as const;
  const text = { ...int, type: "text" } as const;
  it("shared parser: Arabic digits, ٫, decimal comma (same rule as mobile now)", () => {
    expect(inputToCell("١٬٢٠٠٫٥", money)).toBe(1200.5);
    expect(inputToCell("12,5", money)).toBe(12.5);
    expect(inputToCell("1,200", money)).toBe(1200);
    expect(inputToCell("۷", int)).toBe(7);
  });
  it("integers error instead of truncating; money > 2dp errors; junk is not sent", () => {
    expect(inputToCell("2.7", int)).toBeUndefined();
    expect(parseImportCell("2.7", int)).toMatchObject({ ok: false, error: "NOT_INTEGER" });
    expect(parseImportCell("12.345", money)).toMatchObject({ ok: false, error: "TOO_MANY_DECIMALS" });
    expect(parseImportCell("-3", money)).toMatchObject({ ok: false, error: "NEGATIVE" });
    expect(inputToCell("abc", money)).toBeUndefined();
    expect(inputToCell("", money)).toBeNull();
    expect(inputToCell(" Watch ", text)).toBe("Watch");
    expect(parseImportCell("x", text)).toBeNull();
  });
  it("the bubble shows the inline error and never commits an invalid cell", () => {
    const b = src("components/ai/EditableImportPreviewBubble.tsx");
    expect(b).toContain("if (cell !== undefined) onCommit(cell)");
    expect(b).toContain("numberErrorText(parsed, dict, locale)");
  });
});

describe("duplicate submit + server messages (source checks)", () => {
  it.each([
    ["app/add-product/page.tsx", "useSubmitLock"],
    ["components/inventory/EditProductModal.tsx", "useSubmitLock"],
    ["components/add-product/Step1Category.tsx", "useSubmitLock"],
    ["components/settings/CategoriesEditor.tsx", "useSubmitLock"],
    ["components/settings/BrandsEditor.tsx", "useSubmitLock"],
    ["components/inventory/ImportProductsModal.tsx", "useSubmitLock"],
    ["app/inventory/[id]/page.tsx", "useSubmitLock"],
    ["app/inventory-count/[id]/page.tsx", "savingRef"],
    ["app/inventory-count/new/page.tsx", "startingRef"],
  ])("%s guards its write with %s", (file, guard) => {
    expect(src(file)).toContain(guard);
  });
  it.each([
    "app/add-product/page.tsx",
    "components/add-product/Step1Category.tsx",
    "components/settings/CategoriesEditor.tsx",
    "components/settings/BrandsEditor.tsx",
    "components/inventory/ImportProductsModal.tsx",
  ])("%s shows the server message, never the raw VALIDATION_ERROR code", (file) => {
    const s = src(file);
    expect(s).toContain("apiErrorMessage(");
    expect(s).not.toMatch(/\.error \|\| `HTTP/);
  });
  it("no type=number left on product / inventory forms; labels carry maxLength 80", () => {
    for (const f of [
      "components/add-product/Step3Details.tsx",
      "components/inventory/EditProductModal.tsx",
      "components/inventory/BulkActionsBar.tsx",
      "components/inventory/InventoryFilters.tsx",
      "app/inventory-count/[id]/page.tsx",
    ]) expect(src(f)).not.toContain('type="number"');
    expect(src("components/settings/CategoriesEditor.tsx").match(/maxLength=\{LABEL_MAX\}/g)?.length).toBe(3);
    expect(src("components/settings/BrandsEditor.tsx")).toContain("maxLength={BRAND_NAME_MAX}");
    expect(src("components/add-product/Step1Category.tsx")).toContain("maxLength={CATEGORY_LABEL_MAX}");
  });
  it("CSV export file names use the local calendar day", () => {
    const c = src("components/inventory/InventoryClient.tsx");
    expect(c).not.toContain("toISOString().slice(0, 10)");
    expect(c).toContain("localToday()");
  });
});
