"use client";

import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { PeriodPlanCards, type PeriodPlanView } from "@/components/pricing/PeriodPlanCards";
import { BASE_MONTHLY_EGP, PERIOD_PLAN_KEYS, PLANS } from "@/lib/payments/plans";
import { Reveal } from "./Reveal";

/**
 * Public pricing: one product with every feature, sold in six periods.
 * Prices come from the typed catalogue (lib/payments/plans.ts), which
 * migration 0072 mirrors into platform_plans for checkout. Every button
 * starts the free trial — no plan is paid for before the owner has used the
 * app; the clicked plan rides along as ?plan= so /billing can pre-select it.
 */
const VIEWS: PeriodPlanView[] = PERIOD_PLAN_KEYS.map((key) => {
  const p = PLANS[key];
  return {
    key,
    periodMonths: p.periodMonths ?? 1,
    priceEgp: p.priceEgp ?? p.monthlyEgp,
    listPriceEgp: p.listPriceEgp ?? null,
    badge: p.badge ?? null,
  };
});

export function Pricing() {
  const { pricing } = useDictionary();
  const locale = useLocale();
  const copy = pricing.period;

  return (
    <section id="pricing" className="relative py-20 md:py-28">
      <div className="max-w-6xl mx-auto px-4 sm:px-6">
        <Reveal>
          <div className="max-w-2xl mx-auto text-center mb-12">
            <span className="font-catchy inline-block text-accent text-base font-bold mb-3 tracking-wide">
              {pricing.eyebrow}
            </span>
            <h2 className="font-display font-black text-3xl md:text-4xl text-text-primary leading-tight tracking-tight">
              {pricing.title}
            </h2>
            <p className="text-text-secondary mt-4 leading-relaxed">{pricing.subhead}</p>
          </div>
        </Reveal>

        <Reveal delay={80}>
          <PeriodPlanCards
            plans={VIEWS}
            copy={copy}
            baseMonthlyEgp={BASE_MONTHLY_EGP}
            action={(plan, highlighted) => (
              <Link href={`/${locale}/signup?plan=${plan.key}`} className="block">
                <Button variant={highlighted ? "primary" : "secondary"} className="w-full py-2.5">
                  {copy.ctaTrial}
                </Button>
              </Link>
            )}
          />
        </Reveal>

        <Reveal>
          <p className="text-center text-xs text-text-secondary mt-8">{pricing.disclaimer}</p>
        </Reveal>
      </div>
    </section>
  );
}
