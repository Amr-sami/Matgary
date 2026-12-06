"use client";

import { useState } from "react";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";
import { SupplierPicker } from "../suppliers/SupplierPicker";
import { BarcodeScannerModal } from "../scanner/BarcodeScannerModal";
import { primeBeep } from "@/lib/scanner/beep";
import { markScan } from "@/lib/scanner/perf";
import { Barcode, Eye, ListChecks, MapPin, Package, Tag } from "@/lib/icons";
import type { BrandDescriptor } from "@/lib/types";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { formatCurrency } from "@/lib/i18n/format";
import { NumberInput } from "@/components/ui/NumberInput";
import { numberFieldValue, type NumberFieldSpec } from "@/lib/forms/number-field";
import { validationText } from "@/lib/forms/messages";
import { ADD_PRODUCT_SPECS, PRODUCT_TEXT_MAX, overlongTag } from "./product-form";

interface Step3DetailsProps {
  brands: BrandDescriptor[];
  form: {
    brand: string;
    customBrand: string;
    name: string;
    /** Number fields keep the typed text; parsed on submit (product-form.ts). */
    quantity: string;
    price: string;
    costPrice: string;
    lowStockThreshold: string;
    sku: string;
    tags: string;
    supplier: string;
    supplierId: string | null;
    location: string;
  };
  onChange: (field: string, value: string | number | null) => void;
  /** Submit moved to the page footer; kept here so Enter inside a field
   *  still saves (the form element calls preventDefault + onSubmit). */
  onSubmit: () => void;
  loading: boolean;
}

// Compact section header — small accent icon + bold title + helper line.
function SectionHeader({
  icon: Icon,
  title,
  subtitle,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  subtitle?: string;
}) {
  return (
    <div className="flex items-start gap-2.5 mb-3">
      <Icon className="w-5 h-5 text-accent mt-0.5 shrink-0" />
      <div>
        <h3 className="text-sm font-semibold text-text-primary leading-tight">
          {title}
        </h3>
        {subtitle && (
          <p className="text-xs text-text-secondary mt-0.5">{subtitle}</p>
        )}
      </div>
    </div>
  );
}

const FIELD_CLASS =
  "w-full px-4 py-2.5 rounded-lg border border-border bg-white text-text-primary placeholder:text-text-secondary focus:outline-none focus:border-accent transition-colors";

// Money input — a NumberInput (typed text, Arabic digits folded, parsed by
// the shared parser) with a non-interactive currency suffix layered on top.
function MoneyInput({
  label,
  value,
  onChange,
  spec,
  currencySuffix,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  spec: NumberFieldSpec;
  currencySuffix: string;
}) {
  return (
    <div className="relative">
      <NumberInput
        label={label}
        value={value}
        onValueChange={onChange}
        spec={spec}
        className={`${FIELD_CLASS} pe-12`}
      />
      <span className="pointer-events-none absolute end-4 top-[34px] text-xs font-medium text-text-secondary">
        {currencySuffix}
      </span>
    </div>
  );
}

export function Step3Details({
  brands,
  form,
  onChange,
  onSubmit,
  loading,
}: Step3DetailsProps) {
  void onSubmit;
  void loading; // submission lives in the page's sticky footer
  const dict = useDictionary();
  const locale = useLocale();
  const t = dict.app.inventory.addProduct.step3;
  const [scannerOpen, setScannerOpen] = useState(false);

  const brandOptions = [
    ...brands.map((b) => b.name).filter((n) => n.toLowerCase() !== "other"),
    "Other",
  ];

  // Computed: margin (sale - cost) — purely informational, drives the
  // success chip in the live preview.
  const price = numberFieldValue(form.price, ADD_PRODUCT_SPECS.price) ?? 0;
  const costPrice = numberFieldValue(form.costPrice, ADD_PRODUCT_SPECS.costPrice) ?? 0;
  const quantity = numberFieldValue(form.quantity, { kind: "integer" }) ?? 0;
  const lowStock = numberFieldValue(form.lowStockThreshold, { kind: "integer" }) ?? 0;
  const margin =
    price > 0 && costPrice > 0 ? price - costPrice : null;
  const marginPct =
    margin != null && price > 0 ? (margin / price) * 100 : null;
  const badTag = overlongTag(form.tags);
  const tagError = badTag
    ? validationText({ code: "TOO_LONG", max: PRODUCT_TEXT_MAX.tag }, dict, locale)
    : undefined;

  const previewBrand =
    form.brand === "Other" ? form.customBrand.trim() : form.brand.trim();
  const previewName = form.name.trim() || t.preview.namePlaceholder;

  // Plain <div>, not <form>: SupplierPicker can open a modal with its own
  // <form> inline (Modal renders without a portal), and nested forms are
  // invalid HTML. Submission is the sticky footer button on the page.
  return (
    <>
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      {/* Form column (left, 2/3 on desktop) */}
      <div className="lg:col-span-2 space-y-6">
        <div>
          <h2 className="text-lg font-bold text-text-primary">{t.heading}</h2>
          <p className="text-sm text-text-secondary mt-0.5">
            {t.subhead}
          </p>
        </div>

        <section className="space-y-4">
          <SectionHeader
            icon={Package}
            title={t.sections.basics.title}
            subtitle={t.sections.basics.subtitle}
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Select
              label={t.fields.brand}
              options={brandOptions.map((b) => ({
                value: b,
                label: b === "Other" ? t.fields.brandOther : b,
              }))}
              value={form.brand}
              onChange={(e) => onChange("brand", e.target.value)}
              placeholder={t.fields.brandPlaceholder}
            />
            {form.brand === "Other" ? (
              <Input
                label={t.fields.newBrand}
                value={form.customBrand}
                onChange={(e) => onChange("customBrand", e.target.value)}
                placeholder={t.fields.newBrandPlaceholder}
                maxLength={PRODUCT_TEXT_MAX.brand}
              />
            ) : (
              <div className="hidden sm:block" aria-hidden />
            )}
            <div className="sm:col-span-2">
              <Input
                label={t.fields.name}
                value={form.name}
                onChange={(e) => onChange("name", e.target.value)}
                placeholder={t.fields.namePlaceholder}
                maxLength={PRODUCT_TEXT_MAX.name}
              />
            </div>
          </div>
        </section>

        <section className="space-y-4">
          <SectionHeader
            icon={Tag}
            title={t.sections.pricing.title}
            subtitle={t.sections.pricing.subtitle}
          />
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <MoneyInput
              label={t.fields.price}
              value={form.price}
              onChange={(v) => onChange("price", v)}
              spec={ADD_PRODUCT_SPECS.price}
              currencySuffix={t.fields.currencySuffix}
            />
            <MoneyInput
              label={t.fields.costPrice}
              value={form.costPrice}
              onChange={(v) => onChange("costPrice", v)}
              spec={ADD_PRODUCT_SPECS.costPrice}
              currencySuffix={t.fields.currencySuffix}
            />
            <NumberInput
              label={t.fields.quantity}
              value={form.quantity}
              onValueChange={(v) => onChange("quantity", v)}
              spec={ADD_PRODUCT_SPECS.quantity}
            />
          </div>
          <NumberInput
            label={t.fields.lowStockThreshold}
            value={form.lowStockThreshold}
            onValueChange={(v) => onChange("lowStockThreshold", v)}
            spec={ADD_PRODUCT_SPECS.lowStockThreshold}
          />
        </section>

        <section className="space-y-4">
          <SectionHeader
            icon={ListChecks}
            title={t.sections.extras.title}
            subtitle={t.sections.extras.subtitle}
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="relative">
              <Input
                label={t.fields.sku}
                value={form.sku}
                onChange={(e) => onChange("sku", e.target.value)}
                placeholder={t.fields.skuPlaceholder}
                maxLength={PRODUCT_TEXT_MAX.sku}
                dir="ltr"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                className="pe-12"
              />
              <button
                type="button"
                onClick={() => {
                  markScan("click");
                  primeBeep();
                  setScannerOpen(true);
                }}
                aria-label={t.fields.skuScanAriaLabel}
                className="absolute end-2 top-[28px] inline-flex items-center justify-center w-9 h-9 rounded-lg text-accent hover:bg-accent-light/60 transition-colors"
              >
                <Barcode className="w-5 h-5" />
              </button>
            </div>
            <Input
              label={t.fields.location}
              value={form.location}
              onChange={(e) => onChange("location", e.target.value)}
              placeholder={t.fields.locationPlaceholder}
              maxLength={PRODUCT_TEXT_MAX.location}
            />
          </div>
          <SupplierPicker
            value={form.supplierId}
            onChange={(id) => onChange("supplierId", id)}
          />
          <Input
            label={t.fields.tags}
            value={form.tags}
            onChange={(e) => onChange("tags", e.target.value)}
            placeholder={t.fields.tagsPlaceholder}
            error={tagError}
          />
        </section>
      </div>

      {/* Preview column (right, 1/3 on desktop, sticky). */}
      <aside className="lg:col-span-1">
        <div className="lg:sticky lg:top-6">
          <div className="bg-bg-main/40 rounded-2xl p-5 border border-border">
            <p className="text-xs text-text-secondary mb-3 flex items-center gap-1.5">
              <Eye className="w-3.5 h-3.5" />
              {t.preview.title}
            </p>

            <div className="bg-white rounded-xl p-4 border border-border shadow-sm">
              {previewBrand && (
                <p className="text-[11px] uppercase tracking-wide text-accent font-bold mb-1" dir="auto">
                  {previewBrand}
                </p>
              )}
              <h4 className="text-base font-bold text-text-primary leading-snug" dir="auto">
                {previewName}
              </h4>

              <div className="mt-3 flex items-baseline gap-2">
                <span className="text-2xl font-extrabold text-text-primary">
                  {price > 0 ? formatCurrency(price, locale) : "—"}
                </span>
              </div>

              {costPrice > 0 && (
                <p className="text-[11px] text-text-secondary mt-0.5">
                  {t.preview.costLine.replace(
                    "{cost}",
                    formatCurrency(costPrice, locale),
                  )}
                </p>
              )}

              <div className="mt-4 grid grid-cols-2 gap-2 text-[11px]">
                <div className="bg-bg-main rounded-lg px-2.5 py-1.5">
                  <p className="text-text-secondary">{t.preview.quantity}</p>
                  <p className="font-bold text-text-primary mt-0.5">
                    {quantity}
                  </p>
                </div>
                <div className="bg-bg-main rounded-lg px-2.5 py-1.5">
                  <p className="text-text-secondary">{t.preview.lowStock}</p>
                  <p className="font-bold text-text-primary mt-0.5">
                    {lowStock}
                  </p>
                </div>
              </div>

              {margin != null && marginPct != null && (
                <div className="mt-3 flex items-center justify-between bg-success-light/60 rounded-lg px-3 py-2">
                  <span className="text-[11px] font-medium text-success">
                    {t.preview.margin}
                  </span>
                  <span className="text-sm font-bold text-success">
                    {formatCurrency(margin, locale)}
                    <span className="text-[11px] font-normal mx-1 opacity-80">
                      ({marginPct.toFixed(0)}%)
                    </span>
                  </span>
                </div>
              )}

              {form.location && (
                <p className="mt-3 text-[11px] text-text-secondary flex items-center gap-1" dir="auto">
                  <MapPin className="w-3.5 h-3.5" />
                  {form.location}
                </p>
              )}

              {form.sku && (
                <p
                  className="mt-1 text-[11px] text-text-secondary font-mono"
                  dir="ltr"
                >
                  {form.sku}
                </p>
              )}
            </div>

            <p className="text-[11px] text-text-secondary mt-3 leading-relaxed">
              {t.preview.footnote}
            </p>
          </div>
        </div>
      </aside>
    </div>
    <BarcodeScannerModal
      isOpen={scannerOpen}
      onClose={() => setScannerOpen(false)}
      onDetected={(code) => {
        onChange("sku", code.slice(0, PRODUCT_TEXT_MAX.sku));
        setScannerOpen(false);
      }}
    />
    </>
  );
}
