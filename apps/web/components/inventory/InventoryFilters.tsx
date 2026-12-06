"use client";

import { cn } from "@/lib/utils";
import type { Category, Gender, CategoryDescriptor } from "@/lib/types";
import { useDictionary } from "@/components/i18n/DictionaryProvider";
import { FilterSelect } from "@/components/ui/FilterSelect";
import { NumberInput } from "@/components/ui/NumberInput";
import { numberFieldValue, type NumberFieldSpec } from "@/lib/forms/number-field";

/** Price filter bounds: optional EGP amounts (decimal keypad — the old
 *  numeric keypad had no decimal point on iOS). */
export const PRICE_FILTER_SPEC: NumberFieldSpec = { kind: "money", optional: true };

/** Parsed filter bound; an invalid entry is ignored (null) — its field shows the error. */
export function priceFilterBound(raw: string): number | null {
  return numberFieldValue(raw, PRICE_FILTER_SPEC) ?? null;
}

export type StockStatus = "in" | "low" | "out";

/**
 * Back-compat export for callers that haven't been migrated to use the dict.
 * New code should pull labels from `dict.app.inventory.filters.stockStatus`.
 */
export const STOCK_STATUS_LABELS: Record<StockStatus, string> = {
  in: "متوفر",
  low: "مخزون منخفض",
  out: "نفذ",
};

interface InventoryFiltersProps {
  /** Per-tenant category list — drives both the filter buttons and the labels. */
  categoryOptions: CategoryDescriptor[];
  selectedCategory: Category | null;
  onCategoryChange: (category: Category | null) => void;
  /** Distinct gender labels surfaced from the loaded products' attributes. */
  genderOptions: string[];
  selectedGender: Gender | null;
  onGenderChange: (gender: Gender | null) => void;
  selectedBrand: string | null;
  onBrandChange: (brand: string | null) => void;
  brands: string[];
  selectedStockStatus: StockStatus | null;
  onStockStatusChange: (status: StockStatus | null) => void;
  minPrice: string;
  maxPrice: string;
  onMinPriceChange: (value: string) => void;
  onMaxPriceChange: (value: string) => void;
  tags: string[];
  selectedTag: string | null;
  onTagChange: (tag: string | null) => void;
  suppliers: string[];
  selectedSupplier: string | null;
  onSupplierChange: (supplier: string | null) => void;
}

export function InventoryFilters({
  categoryOptions,
  selectedCategory,
  onCategoryChange,
  genderOptions,
  selectedGender,
  onGenderChange,
  selectedBrand,
  onBrandChange,
  brands,
  selectedStockStatus,
  onStockStatusChange,
  minPrice,
  maxPrice,
  onMinPriceChange,
  onMaxPriceChange,
  tags,
  selectedTag,
  onTagChange,
  suppliers,
  selectedSupplier,
  onSupplierChange,
}: InventoryFiltersProps) {
  const dict = useDictionary();
  const t = dict.app.inventory.filters;
  const minBound = priceFilterBound(minPrice);
  const maxBound = priceFilterBound(maxPrice);
  const priceRangeInverted = minBound !== null && maxBound !== null && minBound > maxBound;
  const stockStatuses: (StockStatus | null)[] = [null, "in", "low", "out"];

  return (
    <div className="space-y-3">
      {/* Category Filter */}
      <div className="flex flex-wrap gap-2">
        <button
          key="cat-all"
          onClick={() => onCategoryChange(null)}
          className={cn(
            "px-4 py-2 rounded-lg text-sm font-medium transition-colors",
            selectedCategory === null
              ? "bg-accent text-white"
              : "bg-white border border-border text-text-secondary hover:border-accent",
          )}
        >
          {t.allCategories}
        </button>
        {categoryOptions.map((cat) => (
          <button
            key={cat.id}
            onClick={() => onCategoryChange(cat.id)}
            className={cn(
              "px-4 py-2 rounded-lg text-sm font-medium transition-colors",
              selectedCategory === cat.id
                ? "bg-accent text-white"
                : "bg-white border border-border text-text-secondary hover:border-accent",
            )}
            dir="auto"
          >
            {cat.label}
          </button>
        ))}
      </div>

      {/* Gender Filter — only render when at least one product surfaces a gender attribute */}
      {genderOptions.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <button
            key="g-all"
            onClick={() => onGenderChange(null)}
            className={cn(
              "px-4 py-2 rounded-lg text-sm font-medium transition-colors",
              selectedGender === null
                ? "bg-accent text-white"
                : "bg-white border border-border text-text-secondary hover:border-accent",
            )}
          >
            {t.allGenders}
          </button>
          {genderOptions.map((g) => (
            <button
              key={g}
              onClick={() => onGenderChange(g)}
              className={cn(
                "px-4 py-2 rounded-lg text-sm font-medium transition-colors",
                selectedGender === g
                  ? "bg-accent text-white"
                  : "bg-white border border-border text-text-secondary hover:border-accent",
              )}
              dir="auto"
            >
              {g}
            </button>
          ))}
        </div>
      )}

      {/* Stock Status Filter */}
      <div className="flex flex-wrap gap-2">
        {stockStatuses.map((s) => (
          <button
            key={s ?? "all"}
            onClick={() => onStockStatusChange(s)}
            className={cn(
              "px-4 py-2 rounded-lg text-sm font-medium transition-colors",
              selectedStockStatus === s
                ? "bg-accent text-white"
                : "bg-white border border-border text-text-secondary hover:border-accent"
            )}
          >
            {s ? t.stockStatus[s] : t.allStatuses}
          </button>
        ))}
      </div>

      {/* Brand + Supplier + Price filters */}
      <div className="flex flex-wrap gap-2">
        {brands.length > 0 && (
          <FilterSelect
            value={selectedBrand}
            onChange={onBrandChange}
            allLabel={t.allBrands}
            options={brands}
          />
        )}
        {suppliers.length > 0 && (
          <FilterSelect
            value={selectedSupplier}
            onChange={onSupplierChange}
            allLabel={t.allSuppliers}
            options={suppliers}
          />
        )}
        <NumberInput
          spec={PRICE_FILTER_SPEC}
          placeholder={t.minPrice}
          aria-label={t.minPrice}
          value={minPrice}
          onValueChange={onMinPriceChange}
          wrapperClassName="w-28"
          className="px-3 py-2 rounded-lg border border-border bg-white text-sm w-28"
        />
        <NumberInput
          spec={PRICE_FILTER_SPEC}
          placeholder={t.maxPrice}
          aria-label={t.maxPrice}
          value={maxPrice}
          onValueChange={onMaxPriceChange}
          wrapperClassName="w-28"
          className="px-3 py-2 rounded-lg border border-border bg-white text-sm w-28"
        />
        {priceRangeInverted && (
          <p role="alert" className="basis-full text-xs text-danger">
            {t.priceRangeInverted}
          </p>
        )}
      </div>

      {/* Tags */}
      {tags.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => onTagChange(null)}
            className={cn(
              "px-3 py-1.5 rounded-full text-xs font-medium transition-colors",
              selectedTag === null
                ? "bg-accent text-white"
                : "bg-white border border-border text-text-secondary hover:border-accent"
            )}
          >
            {t.allTags}
          </button>
          {tags.map((tag) => (
            <button
              key={tag}
              onClick={() => onTagChange(selectedTag === tag ? null : tag)}
              className={cn(
                "px-3 py-1.5 rounded-full text-xs font-medium transition-colors",
                selectedTag === tag
                  ? "bg-accent text-white"
                  : "bg-white border border-border text-text-secondary hover:border-accent"
              )}
              dir="auto"
            >
              #{tag}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
