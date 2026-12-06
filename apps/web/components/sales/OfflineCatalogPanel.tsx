"use client";

import { useMemo, useState } from "react";
import { Search } from "@/lib/icons";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { formatCurrency } from "@/lib/i18n/format";
import { searchSnapshot } from "@/lib/offline/snapshot-guard";
import type { PosCatalog } from "@/hooks/usePosCatalog";

/**
 * What the POS shows when it has no live product list (audit 2026-12, final
 * phase — A-5): a clearly marked, read-only view of the last snapshot. It has
 * no cart, no "add" and no submit, so nothing here can record a sale or move
 * stock; prices and stock are labelled as of the last sync.
 */
export function OfflineCatalogPanel({ catalog }: { catalog: Extract<PosCatalog, { mode: "offline" | "unavailable" }> }) {
  const dict = useDictionary();
  const locale = useLocale();
  const t = dict.app.sales.form.offlineCatalog;
  const [query, setQuery] = useState("");
  const products = catalog.mode === "offline" ? catalog.snapshot.products : null;
  const results = useMemo(() => (products ? searchSnapshot(products, query) : []), [products, query]);

  const syncedLabel =
    catalog.mode === "offline"
      ? new Intl.DateTimeFormat(locale === "en" ? "en-EG" : "ar-EG", {
          dateStyle: "medium",
          timeStyle: "short",
          numberingSystem: "latn",
        } as Intl.DateTimeFormatOptions).format(new Date(catalog.syncedAt))
      : "";

  return (
    <div className="bg-white rounded-xl border border-orange-200 overflow-hidden" data-testid="pos-offline-catalog" role="region" aria-live="polite">
      <div className="px-4 py-3 bg-orange-50 border-b border-orange-100">
        <p className="font-bold text-orange-900">{catalog.mode === "offline" ? t.title : t.unavailableTitle}</p>
        <p className="text-sm text-orange-800 mt-1" data-testid="pos-offline-status">
          {catalog.mode === "offline"
            ? t.body.replace("{time}", syncedLabel)
            : catalog.reason === "expired"
              ? t.unavailableExpired
              : catalog.reason === "corrupt" || catalog.reason === "unavailable"
                ? t.unavailableBroken
                : t.unavailableMissing}
        </p>
        <p className="text-xs text-orange-700 mt-1">{t.retrying}</p>
      </div>

      {products && (
        <div className="p-4 space-y-3">
          <p className="text-xs text-text-secondary">{t.countLabel.replace("{n}", String(products.length))}</p>
          <label className="flex items-center gap-2 border border-border rounded-lg px-3 py-2">
            <Search className="w-4 h-4 text-text-secondary" aria-hidden />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t.searchPlaceholder}
              aria-label={t.searchPlaceholder}
              className="flex-1 bg-transparent outline-none text-sm"
              dir="auto"
              data-testid="pos-offline-search"
            />
          </label>
          {query.trim() && results.length === 0 && <p className="text-sm text-text-secondary">{t.noMatch}</p>}
          <ul className="divide-y divide-border" data-testid="pos-offline-results">
            {results.map((p) => (
              <li key={p.id} className="py-2 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium text-sm truncate" dir="auto">{p.name}</p>
                  <p className="text-xs text-text-secondary" dir="auto">
                    {[p.brand, p.sku].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <div className="text-end shrink-0">
                  <p className="text-sm font-semibold">{formatCurrency(p.price, locale)}</p>
                  <p className="text-[11px] text-text-secondary">{t.stockAsOfSync.replace("{n}", String(p.quantity))}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
