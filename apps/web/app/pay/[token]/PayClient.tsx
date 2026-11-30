"use client";

import { useState } from "react";

import { Button } from "@/components/ui/Button";
import { useDictionary } from "@/components/i18n/DictionaryProvider";
import { PeriodPlanCards, type PeriodPlanView } from "@/components/pricing/PeriodPlanCards";

export function PayClient({
  token,
  locale,
  storeName,
  status,
  ended,
  plans,
  baseMonthlyEgp,
  selectedKey,
}: {
  token: string;
  locale: "ar" | "en";
  storeName: string;
  status: string;
  ended: boolean;
  plans: PeriodPlanView[];
  baseMonthlyEgp: number;
  selectedKey?: string | null;
}) {
  const dict = useDictionary();
  const t = dict.payLink;
  const copy = dict.pricing.period;
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Opened from the app with a plan picked → show just that plan, one tap to pay.
  const chosen = plans.find((p) => p.key === selectedKey) ?? null;
  const [showAll, setShowAll] = useState(!chosen);
  const fmt = (n: number) => n.toLocaleString("en-US");

  const pay = async (plan: string) => {
    setBusy(plan);
    setError(null);
    try {
      const res = await fetch(`/api/pay/${encodeURIComponent(token)}/checkout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan }),
      });
      const json = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (res.ok && json.url) {
        window.location.href = json.url;
        return;
      }
      setError(
        json.error === "LINK_INVALID"
          ? t.expiredBody
          : json.error === "LIFETIME_SOLD_OUT"
            ? t.lifetimeSoldOut
            : t.checkoutFailed,
      );
    } catch {
      setError(t.checkoutFailed);
    }
    setBusy(null);
  };

  return (
    <main dir={locale === "ar" ? "rtl" : "ltr"} className="min-h-screen bg-white">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-10 md:py-14 space-y-8">
        <header className="space-y-3">
          <p className="font-display font-black text-2xl text-accent">{t.brand}</p>
          <h1 className="font-display font-black text-3xl md:text-4xl text-text-primary leading-tight">
            {ended ? t.titleEnded : t.title}
          </h1>
          <div className="inline-flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-text-primary px-4 py-2.5">
            <span className="font-bold text-text-primary">{storeName}</span>
            <span className={ended ? "text-danger font-bold" : "text-text-secondary"}>{status}</span>
          </div>
          <p className="text-text-secondary">{t.subtitle}</p>
        </header>

        {chosen && !showAll ? (
          <section
            data-testid="chosen-plan"
            className="max-w-md rounded-2xl border-2 border-accent bg-white p-6 space-y-5"
          >
            <div className="space-y-1">
              <p className="text-sm font-bold text-text-secondary">{t.yourPlan}</p>
              <h2 className="font-display font-black text-2xl text-text-primary">
                {(copy.names as Record<string, string>)[chosen.key] ?? chosen.key}
              </h2>
            </div>
            <div className="space-y-1.5">
              <div className="flex items-baseline gap-1.5 flex-wrap">
                <span dir="ltr" className="font-display font-black text-5xl text-text-primary tracking-tight leading-none">
                  {fmt(chosen.priceEgp)}
                </span>
                <span className="text-sm font-bold text-text-secondary">
                  {copy.currency}
                  {chosen.periodMonths === 0 ? ` ${copy.lifetimeOnce}` : ""}
                </span>
              </div>
              {chosen.periodMonths > 1 && (
                <p className="text-sm text-text-secondary">
                  <span dir="ltr">{fmt(Math.round(chosen.priceEgp / chosen.periodMonths))}</span> {copy.currency}
                  {copy.perMonth}
                </p>
              )}
              {chosen.listPriceEgp && chosen.listPriceEgp > chosen.priceEgp ? (
                <p className="text-sm">
                  <span className="text-text-secondary">
                    {copy.insteadOf} <s dir="ltr">{fmt(chosen.listPriceEgp)}</s>
                  </span>{" "}
                  <span className="font-bold text-success">
                    · {copy.save.replace("{amount}", fmt(chosen.listPriceEgp - chosen.priceEgp))}
                  </span>
                </p>
              ) : null}
            </div>
            <Button
              variant="primary"
              className="w-full py-3 text-base"
              loading={busy === chosen.key}
              disabled={busy !== null}
              onClick={() => void pay(chosen.key)}
              data-testid="pay-chosen"
            >
              {t.payAmount.replace("{amount}", fmt(chosen.priceEgp)).replace("{currency}", copy.currency)}
            </Button>
            <button
              type="button"
              className="w-full text-sm font-bold text-accent underline underline-offset-4"
              onClick={() => setShowAll(true)}
              disabled={busy !== null}
            >
              {t.changePlan}
            </button>
          </section>
        ) : (
        <PeriodPlanCards
          plans={plans}
          copy={copy}
          baseMonthlyEgp={baseMonthlyEgp}
          selectedKey={selectedKey}
          action={(plan, highlighted) => (
            <Button
              variant={highlighted ? "primary" : "secondary"}
              className="w-full py-2.5"
              loading={busy === plan.key}
              disabled={busy !== null}
              onClick={() => void pay(plan.key)}
            >
              {t.pay}
            </Button>
          )}
        />
        )}

        {error && <p className="text-sm text-danger text-center">{error}</p>}

        <p className="text-center text-xs text-text-secondary leading-relaxed">{t.secureNote}</p>
      </div>
    </main>
  );
}
