"use client";

import { useState, useEffect } from "react";
import { useMoneyVisibility } from "@/lib/finance/use-money-visibility";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { SupplierPicker } from "../suppliers/SupplierPicker";
import { SortSelect } from "../ui/FilterSelect";
import { BarcodeScannerModal } from "../scanner/BarcodeScannerModal";
import { primeBeep } from "@/lib/scanner/beep";
import { markScan } from "@/lib/scanner/perf";
import { Barcode } from "@/lib/icons";
import { updateProduct } from "@/lib/api/products";
import { useCategories } from "@/hooks/useCategories";
import type { Product } from "@/lib/types";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { NumberInput } from "@/components/ui/NumberInput";
import { numberToField } from "@/lib/forms/number-field";
import { validationText } from "@/lib/forms/messages";
import { ApiError, apiFieldErrors, isValidationBody } from "@/lib/forms/api-error";
import { useSubmitLock } from "@/lib/forms/submit-lock";
import {
  EDIT_PRODUCT_SPECS,
  PRODUCT_TEXT_MAX,
  overlongTag,
  parseProductNumbers,
  splitTags,
} from "@/components/add-product/product-form";

interface EditProductModalProps {
  isOpen: boolean;
  onClose: () => void;
  product: Product | null;
  onSuccess: () => void;
}

export function EditProductModal({
  isOpen,
  onClose,
  product,
  onSuccess,
}: EditProductModalProps) {
  const dict = useDictionary();
  const t = dict.app.inventory.editForm;
  const locale = useLocale();
  const { data: categories } = useCategories();
  const { pending: loading, run } = useSubmitLock();
  // Server VALIDATION_ERROR fields mapped onto the inputs (by body path).
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [showErrors, setShowErrors] = useState(false);
  const [name, setName] = useState("");
  const [brand, setBrand] = useState("");
  // Number fields keep the typed text; parsed on save (never Number("") → 0).
  const [quantity, setQuantity] = useState("");
  const [price, setPrice] = useState("");
  const [costPrice, setCostPrice] = useState("");
  // SEC-09: callers without view_cost never get costPrice — hide the field
  // and never send it (the server would drop it anyway; cost is kept).
  const showCost = useMoneyVisibility().cost;
  const [lowStockThreshold, setLowStockThreshold] = useState("3");
  const [sku, setSku] = useState("");
  const [tags, setTags] = useState("");
  const [supplier, setSupplier] = useState("");
  const [supplierId, setSupplierId] = useState<string | null>(null);
  const [location, setLocation] = useState("");
  // categoryId is intentionally separate from `product` because we want
  // to let the owner re-categorise; the parent passes the current value
  // via `product.category` (the FK).
  const [categoryId, setCategoryId] = useState<string>("");
  const [scannerOpen, setScannerOpen] = useState(false);

  useEffect(() => {
    if (product && isOpen) {
      setName(product.name);
      setBrand(product.brand || "");
      setQuantity(numberToField(product.quantity));
      setPrice(numberToField(product.price));
      setCostPrice(numberToField(product.costPrice));
      setLowStockThreshold(numberToField(product.lowStockThreshold || 3));
      setServerErrors({});
      setShowErrors(false);
      setSku(product.sku || "");
      setTags((product.tags || []).join(", "));
      setSupplier(product.supplier || "");
      setSupplierId(product.supplierId ?? null);
      setLocation(product.location || "");
      setCategoryId(product.category);
    }
  }, [product, isOpen]);

  const numbers = parseProductNumbers(
    { quantity, price, costPrice: showCost ? costPrice : "", lowStockThreshold },
    EDIT_PRODUCT_SPECS,
  );
  const badTag = overlongTag(tags);

  const handleSave = () => run(async () => {
    if (!product) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      alert(t.errors.nameRequired);
      return;
    }
    if (!numbers.ok || badTag) {
      setShowErrors(true);
      return;
    }
    const n = numbers.values;
    setServerErrors({});
    try {
      const tagList = splitTags(tags);
      await updateProduct(product.id, {
        name: trimmedName,
        brand: brand.trim(),
        quantity: n.quantity,
        price: n.price,
        // A cleared cost is "unknown" (null), no longer a silent 0.
        ...(showCost ? { costPrice: n.costPrice } : {}),
        lowStockThreshold: n.lowStockThreshold,
        sku: sku.trim(),
        // When a supplier is linked, clear the legacy free-text field so it
        // doesn't shadow the FK on next read.
        supplier: supplierId ? "" : supplier.trim(),
        supplierId,
        location: location.trim(),
        tags: tagList,
        // Only send categoryId when it differs from the current value —
        // skips an unnecessary catalog cache bust on every save.
        ...(categoryId && categoryId !== product.category
          ? { categoryId }
          : {}),
      });
      onSuccess();
      onClose();
    } catch (error) {
      console.error(error);
      if (error instanceof ApiError && isValidationBody(error.body)) {
        const fields = apiFieldErrors(error.body, dict, locale, (p) => p.split(".")[0]);
        setServerErrors(fields);
        if (Object.keys(fields).length === 0) alert(error.message);
        return;
      }
      alert(t.errors.updateFailed);
    }
  });

  const tagError = badTag
    ? validationText({ code: "TOO_LONG", max: PRODUCT_TEXT_MAX.tag }, dict, locale)
    : serverErrors.tags;

  if (!product) return null;

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t.title}>
      <div className="space-y-4">
        <Input
          label={t.fields.name}
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={PRODUCT_TEXT_MAX.name}
          error={serverErrors.name}
        />

        <Input
          label={t.fields.brand}
          type="text"
          value={brand}
          onChange={(e) => setBrand(e.target.value)}
          maxLength={PRODUCT_TEXT_MAX.brand}
          error={serverErrors.brand}
        />

        {/* Category picker — added in the inventory-edit UX pass so the
            owner can re-categorise a product without going back to the
            full /add-product wizard. */}
        <div>
          <label className="block text-sm font-medium text-text-secondary mb-1.5">
            {t.fields.category}
          </label>
          <SortSelect
            value={categoryId}
            onChange={setCategoryId}
            options={categories.map((c) => ({ value: c.id, label: c.label }))}
            fullWidth
            ariaLabel={t.fields.category}
          />
        </div>

        <NumberInput
          label={t.fields.quantity}
          value={quantity}
          onValueChange={setQuantity}
          spec={EDIT_PRODUCT_SPECS.quantity}
          showError={showErrors}
          error={serverErrors.quantity}
        />

        <NumberInput
          label={t.fields.price}
          value={price}
          onValueChange={setPrice}
          spec={EDIT_PRODUCT_SPECS.price}
          showError={showErrors}
          error={serverErrors.price}
        />

        {showCost && (
          <NumberInput
            label={t.fields.costPrice}
            value={costPrice}
            onValueChange={setCostPrice}
            spec={EDIT_PRODUCT_SPECS.costPrice}
            showError={showErrors}
            error={serverErrors.costPrice}
          />
        )}

        <NumberInput
          label={t.fields.lowStockThreshold}
          value={lowStockThreshold}
          onValueChange={setLowStockThreshold}
          spec={EDIT_PRODUCT_SPECS.lowStockThreshold}
          showError={showErrors}
          error={serverErrors.lowStockThreshold}
        />

        <div className="relative">
          <Input
            label={t.fields.sku}
            type="text"
            value={sku}
            onChange={(e) => setSku(e.target.value)}
            maxLength={PRODUCT_TEXT_MAX.sku}
            dir="ltr"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            error={serverErrors.sku}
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

        <SupplierPicker
          value={supplierId}
          onChange={setSupplierId}
          label={t.fields.supplier}
        />
        {!supplierId && supplier && (
          <Input
            label={t.fields.legacySupplier}
            type="text"
            value={supplier}
            onChange={(e) => setSupplier(e.target.value)}
            maxLength={PRODUCT_TEXT_MAX.supplier}
            error={serverErrors.supplier}
          />
        )}

        <Input
          label={t.fields.location}
          type="text"
          value={location}
          onChange={(e) => setLocation(e.target.value)}
          maxLength={PRODUCT_TEXT_MAX.location}
          error={serverErrors.location}
        />

        <Input
          label={t.fields.tags}
          type="text"
          value={tags}
          onChange={(e) => setTags(e.target.value)}
          placeholder={t.fields.tagsPlaceholder}
          error={tagError}
        />

        <div className="flex gap-3 pt-4">
          <Button variant="ghost" onClick={onClose} className="flex-1">
            {dict.app.common.cancel}
          </Button>
          <Button onClick={handleSave} loading={loading} disabled={loading} className="flex-1">
            {t.save}
          </Button>
        </div>
      </div>

      <BarcodeScannerModal
        isOpen={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetected={(code) => {
          setSku(code.slice(0, PRODUCT_TEXT_MAX.sku));
          setScannerOpen(false);
        }}
      />
    </Modal>
  );
}
