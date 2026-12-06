"use client";

import type { SalesKpis } from "@/lib/sales/history-model";
import { Receipt, Wallet, Percent, ShoppingBasket, TrendingUp } from "@/lib/icons";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { formatCurrency, formatPercent } from "@/lib/i18n/format";

interface SalesKpiCardsProps {
  kpis: SalesKpis; // over the date-ranged sales
  rangeLabel: string;
}

export function SalesKpiCards({ kpis, rangeLabel }: SalesKpiCardsProps) {
  const dict = useDictionary();
  const locale = useLocale();
  const t = dict.app.sales.kpi;
  // Computed on the server by computeKpis (lib/sales/history-model.ts), the
  // code that used to run here over every sale in the range (audit 2026-12).
  const { revenue, profit, lossAmount, lossLines, avgBasket, avgDiscountFraction, invoices } = kpis;

  const profitSubtitle =
    lossLines > 0
      ? t.profitLossHint
          .replace("{n}", String(lossLines))
          .replace("{amount}", formatCurrency(Math.abs(lossAmount), locale))
      : undefined;

  return (
    <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
      <Card
        icon={<Receipt className="w-5 h-5" />}
        label={t.invoicesInRange.replace("{range}", rangeLabel)}
        value={String(invoices)}
      />
      <Card
        icon={<Wallet className="w-5 h-5" />}
        label={t.netSales}
        value={formatCurrency(revenue, locale)}
        tone="accent"
      />
      <Card
        icon={<TrendingUp className="w-5 h-5" />}
        label={t.netProfit}
        value={formatCurrency(profit, locale)}
        tone={profit < 0 ? "danger" : "success"}
        subtitle={profitSubtitle}
      />
      <Card
        icon={<ShoppingBasket className="w-5 h-5" />}
        label={t.avgBasket}
        value={formatCurrency(avgBasket, locale)}
      />
      <Card
        icon={<Percent className="w-5 h-5" />}
        label={t.avgDiscount}
        value={formatPercent(avgDiscountFraction, locale)}
      />
    </div>
  );
}

function Card({
  icon,
  label,
  value,
  subtitle,
  tone = "default",
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  subtitle?: string;
  tone?: "default" | "accent" | "success" | "danger";
}) {
  const iconClass =
    tone === "accent"
      ? "text-accent"
      : tone === "success"
        ? "text-success"
        : tone === "danger"
          ? "text-danger"
          : "text-text-secondary";
  const valueClass = tone === "danger" ? "text-danger" : "";
  return (
    <div className="rounded-xl p-4 border border-border bg-white">
      <div className={`flex items-center gap-2 mb-1 ${iconClass}`}>
        {icon}
        <span className="text-xs text-text-secondary">{label}</span>
      </div>
      <p className={`text-lg font-bold leading-tight ${valueClass}`}>{value}</p>
      {subtitle && (
        <p className={`text-[10px] mt-0.5 ${tone === "danger" ? "text-danger" : "text-orange-600"}`}>
          {subtitle}
        </p>
      )}
    </div>
  );
}
