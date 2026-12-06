"use client";

import { cn } from "@/lib/utils";
import { CATEGORY_LABELS, GENDER_LABELS, type Category, type Gender, type PaymentMethod } from "@/lib/types";
import { methodsFor } from "@/components/collections/rules";
import { useDictionary } from "@/components/i18n/DictionaryProvider";
import { isRangeInverted } from "@/lib/forms/dates";
import { FilterSelect, SortSelect } from "@/components/ui/FilterSelect";

export type DateRangeKey = "today" | "yesterday" | "7d" | "30d" | "thisMonth" | "all" | "custom";

/**
 * Kept for back-compat with components that haven't been rewired to use
 * `dict.app.dateRange` yet (e.g. Purchases). New code should pull labels
 * from the dictionary instead of this constant.
 */
export const DATE_RANGE_LABELS: Record<DateRangeKey, string> = {
  today: "اليوم",
  yesterday: "أمس",
  "7d": "آخر 7 أيام",
  "30d": "آخر 30 يوم",
  thisMonth: "هذا الشهر",
  all: "الكل",
  custom: "مخصص",
};

/** Digital collections (doc 15 spec 12 §4.5): the `coll=` filter values. */
export type SalesCollectionFilter = "pending" | "confirmed" | "rejected" | "any";

export type SalesSortKey =
  | "newest"
  | "oldest"
  | "totalDesc"
  | "totalAsc"
  | "qtyDesc"
  | "qtyAsc";

interface SalesFiltersProps {
  selectedCategory: Category | null;
  onCategoryChange: (category: Category | null) => void;
  selectedGender: Gender | null;
  onGenderChange: (gender: Gender | null) => void;
  selectedStatus: "all" | "sold" | "returned";
  onStatusChange: (status: "all" | "sold" | "returned") => void;
  selectedBrand: string | null;
  onBrandChange: (brand: string | null) => void;
  brands: string[];
  dateRange: DateRangeKey;
  onDateRangeChange: (range: DateRangeKey) => void;
  customFrom: string;
  customTo: string;
  onCustomFromChange: (v: string) => void;
  onCustomToChange: (v: string) => void;
  discountOnly: boolean;
  onDiscountOnlyChange: (v: boolean) => void;
  sort: SalesSortKey;
  onSortChange: (s: SalesSortKey) => void;
  query: string;
  onQueryChange: (v: string) => void;
  /** Digital collections: payment-method and transfer-status filters,
   *  rendered only while the feature is on for the branch. */
  selectedPay?: PaymentMethod | null;
  onPayChange?: (v: PaymentMethod | null) => void;
  selectedCollection?: SalesCollectionFilter | null;
  onCollectionChange?: (v: SalesCollectionFilter | null) => void;
  collectionsOn?: boolean;
}

export function SalesFilters({
  selectedCategory,
  onCategoryChange,
  selectedGender,
  onGenderChange,
  selectedStatus,
  onStatusChange,
  selectedBrand,
  onBrandChange,
  brands,
  dateRange,
  onDateRangeChange,
  customFrom,
  customTo,
  onCustomFromChange,
  onCustomToChange,
  discountOnly,
  onDiscountOnlyChange,
  sort,
  onSortChange,
  query,
  onQueryChange,
  selectedPay = null,
  onPayChange,
  selectedCollection = null,
  onCollectionChange,
  collectionsOn = false,
}: SalesFiltersProps) {
  const dict = useDictionary();
  const t = dict.app.sales.filters;
  const dr = dict.app.dateRange;
  const rangeInverted = isRangeInverted(customFrom, customTo);
  const dateRangeLabels: Record<DateRangeKey, string> = {
    today: dr.today,
    yesterday: dr.yesterday,
    "7d": dr["7d"],
    "30d": dr["30d"],
    thisMonth: dr.thisMonth,
    all: dr.all,
    custom: dr.custom,
  };
  const sortLabels: Record<SalesSortKey, string> = {
    newest: t.sort.newest,
    oldest: t.sort.oldest,
    totalDesc: t.sort.totalDesc,
    totalAsc: t.sort.totalAsc,
    qtyDesc: t.sort.qtyDesc,
    qtyAsc: t.sort.qtyAsc,
  };

  const categories: (Category | null)[] = [null, "watches", "perfumes", "sunglasses"];
  const genders: (Gender | null)[] = [null, "male", "female"];
  const statuses: { value: "all" | "sold" | "returned"; label: string }[] = [
    { value: "all", label: t.status.all },
    { value: "sold", label: t.status.sold },
    { value: "returned", label: t.status.returned },
  ];
  const ranges: DateRangeKey[] = ["today", "yesterday", "7d", "30d", "thisMonth", "all", "custom"];

  return (
    <div className="space-y-3 bg-white rounded-xl border border-border p-3">
      <input
        type="text"
        placeholder={t.searchPlaceholder}
        value={query}
        maxLength={200}
        onChange={(e) => onQueryChange(e.target.value)}
        className="w-full px-4 py-2.5 rounded-lg border border-border bg-white text-sm focus:outline-none focus:ring-2 focus:ring-accent"
      />

      {/* Date range */}
      <div className="flex gap-2 overflow-x-auto lg:flex-wrap lg:overflow-visible [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {ranges.map((r) => (
          <button
            key={r}
            onClick={() => onDateRangeChange(r)}
            className={cn(
              "px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 min-h-11 lg:min-h-0",
              dateRange === r
                ? "bg-accent text-white"
                : "bg-white border border-border text-text-secondary hover:border-accent"
            )}
          >
            {dateRangeLabels[r]}
          </button>
        ))}
      </div>

      {dateRange === "custom" && (
        <div className="flex gap-2 overflow-x-auto lg:flex-wrap lg:overflow-visible [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <input
            type="date"
            value={customFrom}
            max={customTo || undefined}
            onChange={(e) => onCustomFromChange(e.target.value)}
            aria-invalid={rangeInverted || undefined}
            className={cn(
              "px-3 py-1.5 rounded-lg border bg-white text-sm",
              rangeInverted ? "border-danger" : "border-border",
            )}
          />
          <input
            type="date"
            value={customTo}
            min={customFrom || undefined}
            onChange={(e) => onCustomToChange(e.target.value)}
            aria-invalid={rangeInverted || undefined}
            className={cn(
              "px-3 py-1.5 rounded-lg border bg-white text-sm",
              rangeInverted ? "border-danger" : "border-border",
            )}
          />
        </div>
      )}
      {dateRange === "custom" && rangeInverted && (
        <p role="alert" className="text-xs text-danger">
          {dict.common.forms.dateRangeInverted}
        </p>
      )}

      {/* Category */}
      <div className="flex gap-2 overflow-x-auto lg:flex-wrap lg:overflow-visible [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {categories.map((cat) => (
          <button
            key={cat ?? "all"}
            onClick={() => onCategoryChange(cat)}
            className={cn(
              "px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 min-h-11 lg:min-h-0",
              selectedCategory === cat
                ? "bg-accent text-white"
                : "bg-white border border-border text-text-secondary hover:border-accent"
            )}
          >
            {cat ? CATEGORY_LABELS[cat] : t.allCategories}
          </button>
        ))}
      </div>

      {/* Gender */}
      <div className="flex gap-2 overflow-x-auto lg:flex-wrap lg:overflow-visible [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {genders.map((g) => (
          <button
            key={g ?? "all"}
            onClick={() => onGenderChange(g)}
            className={cn(
              "px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 min-h-11 lg:min-h-0",
              selectedGender === g
                ? "bg-accent text-white"
                : "bg-white border border-border text-text-secondary hover:border-accent"
            )}
          >
            {g ? GENDER_LABELS[g] : t.allGenders}
          </button>
        ))}
      </div>

      {/* Status + brand + sort + discount-only */}
      <div className="flex flex-wrap gap-2 items-center">
        {statuses.map((s) => (
          <button
            key={s.value}
            onClick={() => onStatusChange(s.value)}
            className={cn(
              "px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 min-h-11 lg:min-h-0",
              selectedStatus === s.value
                ? "bg-accent text-white"
                : "bg-white border border-border text-text-secondary hover:border-accent"
            )}
          >
            {s.label}
          </button>
        ))}

        {brands.length > 0 && (
          <FilterSelect
            value={selectedBrand}
            onChange={onBrandChange}
            allLabel={t.allBrands}
            options={brands}
          />
        )}

        {collectionsOn && onPayChange && (
          <div data-testid="sales-filter-pay">
            <FilterSelect
              value={selectedPay}
              onChange={(v) => onPayChange(v as PaymentMethod | null)}
              allLabel={dict.app.collections.web.salesFilter.payAll}
              ariaLabel={dict.app.collections.web.salesFilter.pay}
              options={methodsFor(true).map((m) => ({ value: m, label: dict.app.catalog.payment[m] }))}
            />
          </div>
        )}
        {collectionsOn && onCollectionChange && (
          <div data-testid="sales-filter-collection">
            <FilterSelect
              value={selectedCollection}
              onChange={(v) => onCollectionChange(v as SalesCollectionFilter | null)}
              allLabel={dict.app.collections.web.salesFilter.collectionAll}
              ariaLabel={dict.app.collections.web.salesFilter.collection}
              options={[
                { value: "pending", label: dict.app.collections.vocab.status.pending },
                { value: "confirmed", label: dict.app.collections.vocab.status.confirmed },
                { value: "rejected", label: dict.app.collections.vocab.status.rejected },
                { value: "any", label: dict.app.collections.web.salesFilter.collectionAny },
              ]}
            />
          </div>
        )}

        <SortSelect
          value={sort}
          onChange={onSortChange}
          options={(Object.keys(sortLabels) as SalesSortKey[]).map((k) => ({
            value: k,
            label: sortLabels[k],
          }))}
          prefix={t.sortPrefix.replace("{label}", "")}
        />

        <label className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-white text-sm cursor-pointer whitespace-nowrap shrink-0 min-h-11 lg:min-h-0">
          <input
            type="checkbox"
            checked={discountOnly}
            onChange={(e) => onDiscountOnlyChange(e.target.checked)}
            className="w-4 h-4 accent-accent"
          />
          <span>{t.discountOnly}</span>
        </label>
      </div>
    </div>
  );
}
