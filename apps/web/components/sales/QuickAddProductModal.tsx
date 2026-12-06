"use client";

// Inline product creation from the sales page. Lets a cashier add an
// item they're holding in their hand to the catalog WITHOUT leaving the
// register: pick a category, type a name + price, save. The new product
// joins the catalog like any other — appears in /inventory, can be edited,
// can be searched and sold again later.
//
// Only the minimum fields are exposed. Anything else (brand, low-stock
// threshold, SKU, supplier, attributes) is set to sensible defaults; the
// cashier can refine it later from /inventory if they care to.
//
// Duplicate-name guard: when the cashier types a name that matches an
// existing product (case-insensitive, trimmed), we surface a warning
// with a "Use existing" action. This prevents accidental duplicates
// like 4× "معجون اسنان". Cashier can still force "Save as new" — the
// guard is soft, not a hard constraint.

import { useEffect, useMemo, useState } from "react";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { SortSelect } from "../ui/FilterSelect";
import { createProduct } from "@/lib/api/products";
import { useCategories } from "@/hooks/useCategories";
import { useProducts } from "@/hooks/useProducts";
import { useDictionary } from "@/components/i18n/DictionaryProvider";
import { NumberInput } from "@/components/ui/NumberInput";
import { numberFieldValue, type NumberFieldSpec } from "@/lib/forms/number-field";
import { useSubmitLock } from "@/lib/forms/submit-lock";

// POST /api/products: name 1–200, price ≥ 0, cost ≥ 0 optional, quantity int ≥ 0.
const NAME_MAX = 200;
const PRICE_SPEC: NumberFieldSpec = { kind: "money" };
const COST_SPEC: NumberFieldSpec = { kind: "money", optional: true };
const QTY_SPEC: NumberFieldSpec = { kind: "integer" };

export interface QuickAddProductModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Pre-fill the name from whatever the cashier typed in search. */
  initialName?: string;
  /** Pre-fill the SKU/barcode (used by the scan-not-found flow). */
  initialSku?: string;
  /** Called with the freshly-created product id so the caller can refresh
   *  its product list AND select the new item. */
  onCreated: (productId: string) => void | Promise<void>;
  /** Called when the cashier hits the "Use existing" duplicate-name
   *  shortcut. The caller decides what "use" means: select for the cart
   *  (POS) or filter the inventory list (browse). Falls back to
   *  onCreated if omitted. */
  onSelectExisting?: (productId: string) => void | Promise<void>;
}

export function QuickAddProductModal({
  isOpen,
  onClose,
  initialName = "",
  initialSku = "",
  onCreated,
  onSelectExisting,
}: QuickAddProductModalProps) {
  const dict = useDictionary();
  const t = dict.app.sales.form.quickAddProduct;
  const { data: categories } = useCategories();
  const { products } = useProducts();

  const [name, setName] = useState(initialName);
  const [categoryId, setCategoryId] = useState<string>("");
  // Typed strings; parsed with the shared rules (junk is an error, not 0).
  const [price, setPrice] = useState("");
  const [costPrice, setCostPrice] = useState("");
  const [quantity, setQuantity] = useState("1");
  // SKU is only surfaced when pre-seeded from a scan — keeps the cashier
  // shortcut single-purpose. Blank → undefined on save.
  const [sku, setSku] = useState(initialSku);
  const { pending: loading, run } = useSubmitLock();
  const [submitTried, setSubmitTried] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // When the cashier triggers "Save as new anyway" we lift the
  // duplicate-name guard for the next save attempt.
  const [overrideDuplicate, setOverrideDuplicate] = useState(false);

  // Reset whenever the modal re-opens with a new search seed.
  useEffect(() => {
    if (isOpen) {
      setName(initialName);
      setSku(initialSku);
      setPrice("");
      setCostPrice("");
      setQuantity("1");
      setSubmitTried(false);
      setError(null);
      setOverrideDuplicate(false);
    }
  }, [isOpen, initialName, initialSku]);

  // Default-select the first category once they load.
  useEffect(() => {
    if (!categoryId && categories.length > 0) {
      setCategoryId(categories[0]!.id);
    }
  }, [categories, categoryId]);

  // Find a product with the same name (case-insensitive, trimmed).
  // null until the cashier has typed something meaningful.
  const duplicate = useMemo(() => {
    const target = name.trim().toLowerCase();
    if (target.length < 2) return null;
    return products.find((p) => p.name.trim().toLowerCase() === target) ?? null;
  }, [name, products]);

  const priceValue = numberFieldValue(price, PRICE_SPEC);
  const costValue = numberFieldValue(costPrice, COST_SPEC);
  const qtyValue = numberFieldValue(quantity, QTY_SPEC);
  const numbersValid = typeof priceValue === "number" && typeof qtyValue === "number" && costValue !== undefined;

  const canSave =
    !loading &&
    name.trim().length > 0 &&
    name.trim().length <= NAME_MAX &&
    categoryId.length > 0 &&
    (!duplicate || overrideDuplicate);

  const handleSave = () =>
    run(async () => {
    setSubmitTried(true);
    if (!numbersValid || typeof priceValue !== "number" || typeof qtyValue !== "number") return;
    setError(null);
    try {
      const { id } = await createProduct({
        name: name.trim(),
        categoryId,
        price: priceValue,
        quantity: qtyValue,
        costPrice: costValue ?? undefined,
        sku: sku.trim().slice(0, 80) || undefined,
      });
      // Await the caller's refresh + select so the parent dropdown
      // re-fetches BEFORE the modal closes — no flash of stale data,
      // and the newly created product is auto-selected for the sale.
      await onCreated(id);
      onClose();
    } catch (e: any) {
      // ApiError.message is the server's localised text for VALIDATION_ERROR.
      setError(e?.message || t.errorGeneric);
    }
    });

  const handleUseExisting = () =>
    run(async () => {
      if (!duplicate) return;
      const cb = onSelectExisting ?? onCreated;
      await cb(duplicate.id);
      onClose();
    });

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t.title}>
      <div className="space-y-4">
        <Input
          label={t.name}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            // Re-arm the guard whenever the cashier edits the name.
            setOverrideDuplicate(false);
          }}
          placeholder={t.namePlaceholder}
          dir="auto"
          maxLength={NAME_MAX}
          autoFocus
        />

        {duplicate && (
          <div className="rounded-lg border border-warning bg-warning-light/40 p-3 space-y-2">
            <p className="text-sm font-semibold text-text-primary" dir="auto">
              {t.duplicateWarning.replace("{name}", duplicate.name)}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                onClick={handleUseExisting}
                disabled={loading}
                className="text-sm"
              >
                {t.useExisting}
              </Button>
              {!overrideDuplicate && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setOverrideDuplicate(true)}
                  disabled={loading}
                  className="text-sm"
                >
                  {t.saveAsNewAnyway}
                </Button>
              )}
            </div>
          </div>
        )}

        <div>
          <label className="block text-sm font-medium text-text-secondary mb-1.5">
            {t.category}
          </label>
          <SortSelect
            value={categoryId}
            onChange={setCategoryId}
            options={categories.map((c) => ({ value: c.id, label: c.label }))}
            fullWidth
            ariaLabel={t.category}
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <NumberInput
            id="quick-add-price"
            label={t.price}
            spec={PRICE_SPEC}
            value={price}
            onValueChange={setPrice}
            placeholder="0"
            showError={submitTried}
          />
          <NumberInput
            id="quick-add-qty"
            label={t.quantity}
            spec={QTY_SPEC}
            value={quantity}
            onValueChange={setQuantity}
            showError={submitTried}
          />
        </div>

        <NumberInput
          id="quick-add-cost"
          label={t.costPrice}
          spec={COST_SPEC}
          value={costPrice}
          onValueChange={setCostPrice}
          placeholder={t.costPricePlaceholder}
          showError={submitTried}
        />

        {error && (
          <p className="text-sm text-danger" role="alert">
            {error}
          </p>
        )}

        <div className="flex gap-3 pt-2">
          <Button variant="ghost" onClick={onClose} className="flex-1">
            {dict.app.common.cancel}
          </Button>
          <Button
            onClick={handleSave}
            loading={loading}
            disabled={!canSave}
            className="flex-1"
          >
            {t.save}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
