"use client";

import { cn } from "@/lib/utils";
import { type DateRangeKey } from "@/components/sales/SalesFilters";
import type { SupplierDescriptor } from "@/lib/types";
import type { PurchaseOrderStatus } from "@/hooks/usePurchaseOrders";
import { useDictionary } from "@/components/i18n/DictionaryProvider";
import { FilterSelect } from "@/components/ui/FilterSelect";
import { isRangeInverted } from "@/lib/forms/dates";

export type PaymentStatusKey = "all" | "unpaid" | "partial" | "paid";

interface PurchasesFiltersProps {
  query: string;
  onQueryChange: (v: string) => void;

  dateRange: DateRangeKey;
  onDateRangeChange: (r: DateRangeKey) => void;
  customFrom: string;
  customTo: string;
  onCustomFromChange: (v: string) => void;
  onCustomToChange: (v: string) => void;

  selectedSupplier: string | null;
  onSupplierChange: (v: string | null) => void;
  suppliers: SupplierDescriptor[];

  selectedStatus: PurchaseOrderStatus | "all";
  onStatusChange: (v: PurchaseOrderStatus | "all") => void;

  paymentStatus: PaymentStatusKey;
  onPaymentStatusChange: (v: PaymentStatusKey) => void;
}

const RANGES: DateRangeKey[] = [
  "today",
  "yesterday",
  "7d",
  "30d",
  "thisMonth",
  "all",
  "custom",
];

const PAYMENTS: PaymentStatusKey[] = ["all", "unpaid", "partial", "paid"];

export function PurchasesFilters({
  query,
  onQueryChange,
  dateRange,
  onDateRangeChange,
  customFrom,
  customTo,
  onCustomFromChange,
  onCustomToChange,
  selectedSupplier,
  onSupplierChange,
  suppliers,
  selectedStatus,
  onStatusChange,
  paymentStatus,
  onPaymentStatusChange,
}: PurchasesFiltersProps) {
  const dict = useDictionary();
  const t = dict.app.purchases.filters;
  const dr = dict.app.dateRange;
  const rangeInverted = isRangeInverted(customFrom, customTo);
  const rangeLabels: Record<DateRangeKey, string> = {
    today: dr.today,
    yesterday: dr.yesterday,
    "7d": dr["7d"],
    "30d": dr["30d"],
    thisMonth: dr.thisMonth,
    all: dr.all,
    custom: dr.custom,
  };
  const statuses: { value: PurchaseOrderStatus | "all"; label: string }[] = [
    { value: "all", label: t.all },
    { value: "draft", label: t.drafts },
    { value: "received", label: t.received },
    { value: "cancelled", label: t.cancelled },
  ];

  return (
    <div className="space-y-3 bg-white rounded-xl border border-border p-3">
      <input
        type="text"
        placeholder={t.searchPlaceholder}
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        className="w-full px-4 py-2.5 rounded-lg border border-border bg-white text-sm focus:outline-none focus:ring-2 focus:ring-accent"
      />

      {/* Date range */}
      <div className="flex gap-2 overflow-x-auto lg:flex-wrap lg:overflow-visible [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {RANGES.map((r) => (
          <button
            key={r}
            type="button"
            onClick={() => onDateRangeChange(r)}
            className={cn(
              "px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 min-h-11 lg:min-h-0",
              dateRange === r
                ? "bg-accent text-white"
                : "bg-white border border-border text-text-secondary hover:border-accent",
            )}
          >
            {rangeLabels[r]}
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
            className={cn("px-3 py-1.5 rounded-lg border border-border bg-white text-sm", rangeInverted && "border-danger")}
          />
          <input
            type="date"
            value={customTo}
            min={customFrom || undefined}
            onChange={(e) => onCustomToChange(e.target.value)}
            aria-invalid={rangeInverted || undefined}
            className={cn("px-3 py-1.5 rounded-lg border border-border bg-white text-sm", rangeInverted && "border-danger")}
          />
          {(customFrom || customTo) && (
            <button
              type="button"
              onClick={() => {
                onCustomFromChange("");
                onCustomToChange("");
              }}
              className="px-3 py-1.5 rounded-lg text-xs text-text-secondary hover:text-danger whitespace-nowrap shrink-0 min-h-11 lg:min-h-0"
            >
              {t.clear}
            </button>
          )}
        </div>
      )}
      {dateRange === "custom" && rangeInverted && (
        <p role="alert" className="text-xs text-danger">{dict.common.forms.dateRangeInverted}</p>
      )}

      {/* Status */}
      <div className="flex gap-2 overflow-x-auto lg:flex-wrap lg:overflow-visible [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {statuses.map((s) => (
          <button
            key={s.value}
            type="button"
            onClick={() => onStatusChange(s.value)}
            className={cn(
              "px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 min-h-11 lg:min-h-0",
              selectedStatus === s.value
                ? "bg-accent text-white"
                : "bg-white border border-border text-text-secondary hover:border-accent",
            )}
          >
            {s.label}
          </button>
        ))}
      </div>

      {/* Payment status + supplier */}
      <div className="flex flex-wrap gap-2 items-center">
        {PAYMENTS.map((p) => (
          <button
            key={p}
            type="button"
            onClick={() => onPaymentStatusChange(p)}
            className={cn(
              "px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 min-h-11 lg:min-h-0",
              paymentStatus === p
                ? "bg-accent text-white"
                : "bg-white border border-border text-text-secondary hover:border-accent",
            )}
          >
            {t.paymentStatus[p]}
          </button>
        ))}

        {suppliers.length > 0 && (
          <FilterSelect
            value={selectedSupplier}
            onChange={onSupplierChange}
            allLabel={t.allSuppliers}
            options={suppliers.map((s) => ({ value: s.id, label: s.name }))}
          />
        )}
      </div>
    </div>
  );
}
