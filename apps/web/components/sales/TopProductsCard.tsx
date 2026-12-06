"use client";

import type { TopProduct } from "@/lib/sales/history-model";
import { Trophy } from "@/lib/icons";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { formatCurrency } from "@/lib/i18n/format";

interface TopProductsCardProps {
  topProducts: TopProduct[];
  limit?: number;
}

export function TopProductsCard({ topProducts, limit = 5 }: TopProductsCardProps) {
  const dict = useDictionary();
  const locale = useLocale();
  const t = dict.app.sales.topProducts;
  // Computed on the server by computeTopProducts (lib/sales/history-model.ts).
  const top = topProducts.slice(0, limit);

  return (
    <div className="bg-white rounded-xl border border-border p-4">
      <div className="flex items-center gap-2 mb-3">
        <Trophy className="w-5 h-5 text-accent" />
        <p className="font-medium">{t.title}</p>
      </div>
      {top.length === 0 ? (
        <p className="text-sm text-text-secondary">{t.empty}</p>
      ) : (
        <ul className="space-y-2">
          {top.map((row, idx) => (
            <li
              key={idx}
              className="flex items-center justify-between text-sm gap-2"
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-5 h-5 rounded-full bg-accent-light text-accent text-xs flex items-center justify-center font-bold shrink-0">
                  {idx + 1}
                </span>
                <span className="truncate" dir="auto">{row.name}</span>
              </div>
              <div className="text-end shrink-0">
                <p className="font-bold text-sm">{formatCurrency(row.revenue, locale)}</p>
                <p className="text-[10px] text-text-secondary">
                  {t.pieces.replace("{n}", String(row.qty))}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
