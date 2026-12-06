"use client";

import { useState } from "react";
import { Trash2, Tag, Wrench, Download, X, Percent, Truck, MapPin, Package } from "@/lib/icons";
import type { Category, Gender, Product } from "@/lib/types";
import { useCategories } from "@/hooks/useCategories";
import { useDictionary } from "@/components/i18n/DictionaryProvider";
import { NumberInput } from "@/components/ui/NumberInput";
import { parseNumberField, type NumberFieldSpec } from "@/lib/forms/number-field";
import { planPricePercent } from "@/lib/api/products";

/** Signed % with ≤ 2 decimals; −100 % is the lowest that keeps prices ≥ 0. */
export const PRICE_PERCENT_SPEC: NumberFieldSpec = { kind: "decimal", decimals: 2, allowNegative: true, min: -100 };
/** Server per-field maxima (app/api/products/[id] and /bulk). */
const TAG_MAX = 40;
const SUPPLIER_MAX = 120;
const LOCATION_MAX = 120;

export type BulkAction =
  | { type: "delete" }
  | { type: "addTag"; tag: string }
  | { type: "pricePercent"; percent: number }
  | { type: "category"; value: Category }
  | { type: "gender"; value: Gender }
  | { type: "supplier"; value: string }
  | { type: "location"; value: string }
  | { type: "exportCsv" };

interface BulkActionsBarProps {
  selected: Product[];
  onClear: () => void;
  onAction: (action: BulkAction) => void;
}

// Built-in gender options as a fallback when no per-category gender attribute
// is defined yet. Keys are the stored attribute values (Arabic in v1 DBs).
const FALLBACK_GENDERS: { value: string; labelKey: "male" | "female" }[] = [
  { value: "رجالي", labelKey: "male" },
  { value: "حريمي", labelKey: "female" },
];

export function BulkActionsBar({ selected, onClear, onAction }: BulkActionsBarProps) {
  const dict = useDictionary();
  const t = dict.app.inventory.bulkActions;
  const { data: categories } = useCategories();
  const [openMenu, setOpenMenu] = useState<null | "tag" | "price" | "category" | "gender" | "supplier" | "location">(null);
  const [tagInput, setTagInput] = useState("");
  const [percentInput, setPercentInput] = useState("");
  const [percentError, setPercentError] = useState<string | null>(null);
  const [percentTouched, setPercentTouched] = useState(false);
  const [supplierInput, setSupplierInput] = useState("");
  const [locationInput, setLocationInput] = useState("");

  if (selected.length === 0) return null;

  const closeMenus = () => setOpenMenu(null);
  const genderLabel = (key: "male" | "female") => (key === "male" ? "رجالي" : "حريمي");

  return (
    <div className="sticky top-2 z-20 bg-accent text-white rounded-xl shadow-lg p-3 flex flex-wrap items-center gap-2">
      <span className="font-medium text-sm whitespace-nowrap shrink-0">
        {t.selectedCount.replace("{n}", String(selected.length))}
      </span>
      <div className="flex-1" />

      {/* Add tag */}
      <div className="relative">
        <button
          onClick={() => setOpenMenu(openMenu === "tag" ? null : "tag")}
          className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-sm whitespace-nowrap shrink-0 min-h-11 lg:min-h-0"
        >
          <Tag className="w-4 h-4" />
          {t.addTag}
        </button>
        {openMenu === "tag" && (
          <div className="absolute end-0 top-full mt-1 bg-white text-text-primary rounded-lg shadow-lg p-2 flex gap-2 min-w-[220px]">
            <input
              autoFocus
              dir="auto"
              value={tagInput}
              maxLength={TAG_MAX}
              onChange={(e) => setTagInput(e.target.value)}
              placeholder={t.tagInputPlaceholder}
              className="flex-1 px-2 py-1.5 border border-border rounded text-sm"
            />
            <button
              onClick={() => {
                if (tagInput.trim()) {
                  onAction({ type: "addTag", tag: tagInput.trim() });
                  setTagInput("");
                  closeMenus();
                }
              }}
              className="px-3 py-1.5 bg-accent text-white rounded text-sm whitespace-nowrap shrink-0 min-h-11 lg:min-h-0"
            >
              {t.apply}
            </button>
          </div>
        )}
      </div>

      {/* Bulk price bump */}
      <div className="relative">
        <button
          onClick={() => setOpenMenu(openMenu === "price" ? null : "price")}
          className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-sm whitespace-nowrap shrink-0 min-h-11 lg:min-h-0"
        >
          <Percent className="w-4 h-4" />
          {t.priceAdjust}
        </button>
        {openMenu === "price" && (
          <div className="absolute end-0 top-full mt-1 bg-white text-text-primary rounded-lg shadow-lg p-2 flex gap-2 min-w-[260px]">
            <NumberInput
              autoFocus
              value={percentInput}
              onValueChange={(v) => {
                setPercentInput(v);
                setPercentError(null);
              }}
              spec={PRICE_PERCENT_SPEC}
              showError={percentTouched}
              error={percentError}
              aria-label={t.priceAdjust}
              placeholder={t.pricePlaceholder}
              wrapperClassName="flex-1"
              className="w-full px-2 py-1.5 border border-border rounded text-sm"
            />
            <button
              onClick={() => {
                setPercentTouched(true);
                const r = parseNumberField(percentInput, PRICE_PERCENT_SPEC);
                if (!r.ok || r.value === null) return; // inline parse error shows
                if (r.value === 0) {
                  setPercentError(t.percentZero);
                  return;
                }
                // Check every selected price before anything is sent.
                const plan = planPricePercent(selected, r.value);
                if (!plan.ok) {
                  const name = selected.find((p) => p.id === plan.productId)?.name ?? "";
                  setPercentError(
                    (plan.reason === "NEGATIVE" ? t.percentNegativeResult : t.percentTooLarge).replace("{name}", name),
                  );
                  return;
                }
                onAction({ type: "pricePercent", percent: r.value });
                setPercentInput("");
                setPercentTouched(false);
                closeMenus();
              }}
              className="px-3 py-1.5 bg-accent text-white rounded text-sm whitespace-nowrap shrink-0 min-h-11 lg:min-h-0"
            >
              {t.applyPercent}
            </button>
          </div>
        )}
      </div>

      {/* Change category — sourced from per-tenant category list */}
      {categories.length > 0 && (
        <div className="relative">
          <button
            onClick={() => setOpenMenu(openMenu === "category" ? null : "category")}
            className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-sm whitespace-nowrap shrink-0 min-h-11 lg:min-h-0"
          >
            <Package className="w-4 h-4" />
            {t.category}
          </button>
          {openMenu === "category" && (
            <div className="absolute end-0 top-full mt-1 bg-white text-text-primary rounded-lg shadow-lg p-2 flex flex-col min-w-[160px]">
              {categories.map((c) => (
                <button
                  key={c.id}
                  onClick={() => {
                    onAction({ type: "category", value: c.id });
                    closeMenus();
                  }}
                  className="flex items-center text-start px-3 py-1.5 hover:bg-gray-100 rounded text-sm min-h-11 lg:min-h-0"
                  dir="auto"
                >
                  {c.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Change gender — fixed list backing the legacy attribute */}
      <div className="relative">
        <button
          onClick={() => setOpenMenu(openMenu === "gender" ? null : "gender")}
          className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-sm whitespace-nowrap shrink-0 min-h-11 lg:min-h-0"
        >
          <Wrench className="w-4 h-4" />
          {t.gender}
        </button>
        {openMenu === "gender" && (
          <div className="absolute end-0 top-full mt-1 bg-white text-text-primary rounded-lg shadow-lg p-2 flex flex-col min-w-[140px]">
            {FALLBACK_GENDERS.map((g) => (
              <button
                key={g.value}
                onClick={() => {
                  onAction({ type: "gender", value: g.value });
                  closeMenus();
                }}
                className="flex items-center text-start px-3 py-1.5 hover:bg-gray-100 rounded text-sm min-h-11 lg:min-h-0"
                dir="auto"
              >
                {genderLabel(g.labelKey)}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Set supplier */}
      <div className="relative">
        <button
          onClick={() => setOpenMenu(openMenu === "supplier" ? null : "supplier")}
          className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-sm whitespace-nowrap shrink-0 min-h-11 lg:min-h-0"
        >
          <Truck className="w-4 h-4" />
          {t.supplier}
        </button>
        {openMenu === "supplier" && (
          <div className="absolute end-0 top-full mt-1 bg-white text-text-primary rounded-lg shadow-lg p-2 flex gap-2 min-w-[240px]">
            <input
              autoFocus
              dir="auto"
              value={supplierInput}
              maxLength={SUPPLIER_MAX}
              onChange={(e) => setSupplierInput(e.target.value)}
              placeholder={t.supplierPlaceholder}
              className="flex-1 px-2 py-1.5 border border-border rounded text-sm"
            />
            <button
              onClick={() => {
                onAction({ type: "supplier", value: supplierInput.trim() });
                setSupplierInput("");
                closeMenus();
              }}
              className="px-3 py-1.5 bg-accent text-white rounded text-sm whitespace-nowrap shrink-0 min-h-11 lg:min-h-0"
            >
              {t.apply}
            </button>
          </div>
        )}
      </div>

      {/* Set location */}
      <div className="relative">
        <button
          onClick={() => setOpenMenu(openMenu === "location" ? null : "location")}
          className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-sm whitespace-nowrap shrink-0 min-h-11 lg:min-h-0"
        >
          <MapPin className="w-4 h-4" />
          {t.location}
        </button>
        {openMenu === "location" && (
          <div className="absolute end-0 top-full mt-1 bg-white text-text-primary rounded-lg shadow-lg p-2 flex gap-2 min-w-[240px]">
            <input
              autoFocus
              dir="auto"
              value={locationInput}
              maxLength={LOCATION_MAX}
              onChange={(e) => setLocationInput(e.target.value)}
              placeholder={t.locationPlaceholder}
              className="flex-1 px-2 py-1.5 border border-border rounded text-sm"
            />
            <button
              onClick={() => {
                onAction({ type: "location", value: locationInput.trim() });
                setLocationInput("");
                closeMenus();
              }}
              className="px-3 py-1.5 bg-accent text-white rounded text-sm whitespace-nowrap shrink-0 min-h-11 lg:min-h-0"
            >
              {t.apply}
            </button>
          </div>
        )}
      </div>

      {/* Export */}
      <button
        onClick={() => onAction({ type: "exportCsv" })}
        className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-sm whitespace-nowrap shrink-0 min-h-11 lg:min-h-0"
      >
        <Download className="w-4 h-4" />
        {t.export}
      </button>

      {/* Delete */}
      <button
        onClick={() => onAction({ type: "delete" })}
        className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-danger hover:bg-danger/90 text-sm whitespace-nowrap shrink-0 min-h-11 lg:min-h-0"
      >
        <Trash2 className="w-4 h-4" />
        {t.delete}
      </button>

      {/* Clear */}
      <button
        onClick={onClear}
        className="inline-flex items-center justify-center p-1.5 rounded-lg hover:bg-white/10 shrink-0 min-h-11 min-w-11 lg:min-h-0 lg:min-w-0"
        title={t.clearTitle}
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}
