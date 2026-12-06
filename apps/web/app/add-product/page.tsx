"use client";

import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { AppShell } from "@/components/layout/AppShell";
import { StepIndicator } from "@/components/add-product/StepIndicator";
import { Step1Category } from "@/components/add-product/Step1Category";
import { Step2Attributes } from "@/components/add-product/Step2Attributes";
import { Step3Details } from "@/components/add-product/Step3Details";
import { Button } from "@/components/ui/Button";
import { Toast } from "@/components/ui/Toast";
import { useCategories } from "@/hooks/useCategories";
import { useCategoryAttributes } from "@/hooks/useCategoryAttributes";
import { useBrands } from "@/hooks/useBrands";
import { ChevronRight, ChevronLeft } from "@/lib/icons";
import { useDictionary } from "@/components/i18n/DictionaryProvider";
import { apiErrorMessage } from "@/lib/forms/api-error";
import { useSubmitLock } from "@/lib/forms/submit-lock";
import {
  ADD_PRODUCT_SPECS,
  PRODUCT_TEXT_MAX,
  overlongTag,
  parseProductNumbers,
  splitTags,
} from "@/components/add-product/product-form";

const EMPTY_FORM = {
  brand: "",
  customBrand: "",
  name: "",
  // Number fields hold the typed text (parsed on submit, never Number("")).
  quantity: "1",
  price: "",
  costPrice: "",
  lowStockThreshold: "3",
  sku: "",
  tags: "",
  supplier: "",
  supplierId: null as string | null,
  location: "",
};

export default function AddProductPage() {
  const dict = useDictionary();
  const t = dict.app.inventory.addProduct;
  const searchParams = useSearchParams();
  // ?sku=<code> deep-link from POS scan-not-found → create-product. We
  // read it once at mount; subsequent ?sku changes (rare) intentionally
  // don't reset the in-progress form.
  const initialSku = searchParams.get("sku")?.trim() ?? "";
  const [step, setStep] = useState(1);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  // attribute_id -> attribute_value_id
  const [attrValues, setAttrValues] = useState<Record<string, string>>({});
  const { pending: loading, run } = useSubmitLock();
  const [toast, setToast] = useState<
    { type: "success" | "error"; message: string } | null
  >(null);
  const [form, setForm] = useState({ ...EMPTY_FORM, sku: initialSku.slice(0, PRODUCT_TEXT_MAX.sku) });

  const {
    data: categories,
    loading: catsLoading,
    refresh: refreshCategories,
  } = useCategories();
  const { data: attributes } = useCategoryAttributes(categoryId);
  const { data: brands, refresh: refreshBrands } = useBrands(categoryId);

  // If the chosen category has no attributes, skip step 2 entirely.
  const skipAttributes = !!categoryId && attributes.length === 0;

  useEffect(() => {
    setAttrValues({});
  }, [categoryId]);

  const handleFormChange = (field: string, value: string | number | null) => {
    if (field === "sku" && typeof value === "string") value = value.slice(0, PRODUCT_TEXT_MAX.sku);
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  const handleNext = () => {
    if (step === 1) setStep(skipAttributes ? 3 : 2);
    else if (step === 2) setStep(3);
  };

  const handleBack = () => {
    if (step === 3) setStep(skipAttributes ? 1 : 2);
    else if (step === 2) setStep(1);
  };

  const allRequiredAttrsAnswered = useMemo(
    () =>
      attributes.filter((a) => a.required).every((a) => !!attrValues[a.id]),
    [attributes, attrValues],
  );

  const canProceedFromStep =
    step === 1 ? !!categoryId : step === 2 ? allRequiredAttrsAnswered : true;

  // Client minimums (price ≥ 1, stock ≥ 1, threshold ≥ 1) are stricter
  // than the server's ≥ 0 — kept on purpose, see product-form.ts.
  const numbers = parseProductNumbers(form, ADD_PRODUCT_SPECS);
  const canSubmit =
    step === 3 &&
    !!categoryId &&
    !!form.name.trim() &&
    form.name.trim().length <= PRODUCT_TEXT_MAX.name &&
    numbers.ok &&
    !overlongTag(form.tags) &&
    !(form.brand === "Other" && !form.customBrand.trim());

  const handleSubmit = () => run(async () => {
    if (!canSubmit || !categoryId || !numbers.ok) return;
    const n = numbers.values;

    try {
      const typedBrand =
        form.brand === "Other" ? form.customBrand.trim() : form.brand.trim();
      const productBrand = typedBrand || undefined;

      const tags = splitTags(form.tags);

      const payload = {
        name: form.name.trim(),
        categoryId,
        brand: productBrand,
        quantity: n.quantity,
        price: n.price,
        // Empty or 0 cost → not sent (unchanged behaviour).
        costPrice: n.costPrice || undefined,
        lowStockThreshold: n.lowStockThreshold,
        sku: form.sku.trim() || undefined,
        supplier: form.supplier.trim() || undefined,
        supplierId: form.supplierId || undefined,
        location: form.location.trim() || undefined,
        tags: tags.length > 0 ? tags : undefined,
        attributeValueIds: Object.values(attrValues),
      };

      const res = await fetch("/api/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        // VALIDATION_ERROR → the server's localised message, never the code.
        throw new Error(apiErrorMessage(err, t.toast.error));
      }

      // If the user typed a brand that isn't in the dropdown yet, register it
      // for this category so it appears in future add-product sessions.
      if (form.brand === "Other" && typedBrand) {
        const known = brands.some(
          (b) => b.name.toLowerCase() === typedBrand.toLowerCase(),
        );
        if (!known) {
          await fetch("/api/brands", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: typedBrand, categoryId }),
          }).catch(() => {});
          await refreshBrands();
        }
      }

      setToast({ type: "success", message: t.toast.success });

      // Reset for the next entry. Cashiers add many products in a row, so
      // we keep the user on the page rather than redirecting.
      setStep(1);
      setCategoryId(null);
      setAttrValues({});
      setForm(EMPTY_FORM);
    } catch (error) {
      setToast({
        type: "error",
        message: error instanceof Error ? error.message : t.toast.error,
      });
    }
  });

  const isFinalStep = step === 3;

  return (
    <AppShell title={t.title}>
      <div className="max-w-6xl mx-auto pb-24">
        <header className="mb-6">
          <h1 className="text-2xl font-bold text-text-primary leading-tight">
            {t.heading}
          </h1>
          <p className="text-sm text-text-secondary mt-1">
            {t.subtitle}
          </p>
        </header>

        <div className="mb-6">
          <StepIndicator currentStep={step} skipStep2={skipAttributes} />
        </div>

        <div className="bg-white rounded-2xl p-5 sm:p-6 border border-border shadow-sm">
          {step === 1 && (
            <Step1Category
              categories={categories}
              selectedId={categoryId}
              onSelect={setCategoryId}
              onCategoryCreated={async () => {
                await refreshCategories();
              }}
              loading={catsLoading}
            />
          )}

          {step === 2 && (
            <Step2Attributes
              attributes={attributes}
              selected={attrValues}
              onSelect={(attrId, valueId) =>
                setAttrValues((prev) => ({ ...prev, [attrId]: valueId }))
              }
            />
          )}

          {step === 3 && categoryId && (
            <Step3Details
              brands={brands}
              form={form}
              onChange={handleFormChange}
              onSubmit={handleSubmit}
              loading={loading}
            />
          )}
        </div>
      </div>

      {/* Sticky action footer — keeps Back / Next / Save anchored at the
          bottom regardless of scroll. Replaces the duplicate submit button
          that lived inside Step 3 and the loose ghost-pair below the card.
          On mobile it sits ABOVE the bottom nav (nav is ~60px + safe area);
          on desktop the nav is hidden so we anchor to the viewport bottom. */}
      <div
        className="fixed inset-x-0 lg:ms-52 z-40 bg-white/95 backdrop-blur border-t border-border px-4 py-3 lg:py-3.5 bottom-[calc(3.75rem+env(safe-area-inset-bottom))] lg:bottom-0"
      >
        <div className="max-w-6xl mx-auto flex items-center justify-between gap-3">
          <Button
            variant="ghost"
            onClick={handleBack}
            disabled={step === 1}
            type="button"
          >
            <ChevronRight className="w-4 h-4 ms-1" />
            {t.footer.back}
          </Button>

          <p className="text-xs text-text-secondary hidden sm:block">
            {isFinalStep
              ? t.footer.readyHint
              : t.footer.stepCounter.replace("{n}", String(step))}
          </p>

          {isFinalStep ? (
            <Button
              onClick={handleSubmit}
              loading={loading}
              disabled={!canSubmit}
            >
              {t.footer.save}
            </Button>
          ) : (
            <Button
              onClick={handleNext}
              disabled={!canProceedFromStep}
              type="button"
            >
              {t.footer.next}
              <ChevronLeft className="w-4 h-4 me-1" />
            </Button>
          )}
        </div>
      </div>

      {toast && (
        <Toast
          type={toast.type}
          message={toast.message}
          onClose={() => setToast(null)}
        />
      )}
    </AppShell>
  );
}
