"use client";

import type { ReactNode } from "react";
import { Check } from "@/lib/icons";
import { cn } from "@/lib/utils";

/**
 * The six period plans as cards, shared by the public pricing section and
 * the in-app /billing page so both always show the same thing.
 *
 * Every plan has every feature; the cards differ only in how long one payment
 * covers. Layout follows the pricing study (reports/Storo subscription
 * pricing model.md):
 *   - the per-month price is the big number, the total + saving sit under it;
 *   - each card shows an honest struck-through price (845 × months, or the
 *     post-launch 1,200 on the monthly plan);
 *   - the year plan is the highlighted default ("most popular");
 *   - lifetime is a separate founder strip under the row, anchoring high.
 */

export interface PeriodPlanView {
  key: string;
  /** 0 = lifetime. */
  periodMonths: number;
  priceEgp: number;
  listPriceEgp: number | null;
  badge: string | null;
}

export interface PeriodPlanCopy {
  names: Record<string, string>;
  currency: string;
  perMonth: string;
  /** "You pay {total}" */
  youPay: string;
  /** "instead of" */
  insteadOf: string;
  /** "Save {amount}" */
  save: string;
  /** Saving line per plan key, e.g. m12 → "2 months free"; falls back to save. */
  savingLabel: Record<string, string>;
  launchNote: string;
  badges: Record<string, string>;
  lifetimeTitle: string;
  lifetimeOnce: string;
  /** "Equal to {months} months of monthly billing" */
  lifetimeEquals: string;
  lifetimeScarcity: string;
  included: string[];
}

const fmt = (n: number) => n.toLocaleString("en-US");

export function PeriodPlanCards({
  plans,
  copy,
  action,
  baseMonthlyEgp,
  selectedKey,
}: {
  plans: PeriodPlanView[];
  copy: PeriodPlanCopy;
  /** Renders the card's button (sign-up link on the landing page, checkout in /billing). */
  action: (plan: PeriodPlanView, highlighted: boolean) => ReactNode;
  /** The monthly price lifetime is compared against. */
  baseMonthlyEgp: number;
  /** Plan to highlight instead of the "popular" one (e.g. picked in the app). */
  selectedKey?: string | null;
}) {
  const periodic = plans.filter((p) => p.periodMonths > 0).sort((a, b) => a.periodMonths - b.periodMonths);
  const lifetime = plans.find((p) => p.periodMonths === 0);

  return (
    <div className="space-y-4">
      <div className="grid sm:grid-cols-2 lg:grid-cols-5 gap-3">
        {periodic.map((plan) => {
          const highlighted = selectedKey ? plan.key === selectedKey : plan.badge === "popular";
          const perMonth = Math.round(plan.priceEgp / plan.periodMonths);
          const saving = plan.listPriceEgp ? plan.listPriceEgp - plan.priceEgp : 0;
          const isMonthly = plan.periodMonths === 1;
          return (
            <article
              key={plan.key}
              data-testid={`plan-${plan.key}`}
              className={cn(
                "relative bg-white rounded-2xl border p-5 flex flex-col",
                highlighted ? "border-accent border-2 shadow-[0_12px_32px_-12px_rgba(18,3,227,0.35)]" : "border-border",
              )}
            >
              <div className="flex items-center justify-between gap-2 min-h-[1.5rem]">
                <h3 className="font-display font-bold text-base text-text-primary">{copy.names[plan.key] ?? plan.key}</h3>
                {plan.badge && copy.badges[plan.badge] && (
                  <span
                    className={cn(
                      "text-[11px] font-bold rounded-full px-2 py-0.5 whitespace-nowrap",
                      highlighted ? "bg-accent text-white" : "border border-accent text-accent",
                    )}
                  >
                    {copy.badges[plan.badge]}
                  </span>
                )}
              </div>

              <div className="mt-4 flex items-baseline gap-1.5 flex-wrap">
                <span dir="ltr" className="font-display font-black text-4xl text-text-primary tracking-tight leading-none">
                  {fmt(perMonth)}
                </span>
                <span className="text-sm font-bold text-text-secondary">
                  {copy.currency}
                  {copy.perMonth}
                </span>
              </div>

              <div className="mt-3 space-y-1 text-sm min-h-[3.25rem]">
                {isMonthly ? (
                  <p className="text-text-secondary">
                    {copy.insteadOf}{" "}
                    <s dir="ltr" className="text-text-secondary">
                      {fmt(plan.listPriceEgp ?? perMonth)}
                    </s>{" "}
                    · {copy.launchNote}
                  </p>
                ) : (
                  <p className="text-text-secondary">
                    {copy.youPay.replace("{total}", fmt(plan.priceEgp))}{" "}
                    {plan.listPriceEgp ? (
                      <>
                        {copy.insteadOf}{" "}
                        <s dir="ltr">{fmt(plan.listPriceEgp)}</s>
                      </>
                    ) : null}
                  </p>
                )}
                {saving > 0 && (
                  <p className="font-bold text-success">
                    {copy.savingLabel[plan.key] ?? copy.save.replace("{amount}", fmt(saving))}
                    {copy.savingLabel[plan.key] ? (
                      <span className="font-medium text-text-secondary">
                        {" "}
                        · {copy.save.replace("{amount}", fmt(saving))}
                      </span>
                    ) : null}
                  </p>
                )}
              </div>

              <div className="flex-1" />
              <div className="mt-5">{action(plan, highlighted)}</div>
            </article>
          );
        })}
      </div>

      {lifetime && (
        <article
          data-testid="plan-lifetime"
          className="bg-white rounded-2xl border border-text-primary p-5 md:p-6 flex flex-col md:flex-row md:items-center gap-4 md:gap-8"
        >
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="font-display font-bold text-lg text-text-primary">{copy.lifetimeTitle}</h3>
              {lifetime.badge && copy.badges[lifetime.badge] && (
                <span className="text-[11px] font-bold rounded-full px-2 py-0.5 bg-text-primary text-white">
                  {copy.badges[lifetime.badge]}
                </span>
              )}
            </div>
            <p className="text-sm text-text-secondary mt-1">
              {copy.lifetimeEquals.replace("{months}", String(Math.round(lifetime.priceEgp / baseMonthlyEgp)))} ·{" "}
              {copy.lifetimeScarcity}
            </p>
          </div>
          <div className="flex items-baseline gap-1.5">
            <span dir="ltr" className="font-display font-black text-4xl text-text-primary tracking-tight leading-none">
              {fmt(lifetime.priceEgp)}
            </span>
            <span className="text-sm font-bold text-text-secondary">
              {copy.currency} {copy.lifetimeOnce}
            </span>
          </div>
          <div className="md:w-56">{action(lifetime, false)}</div>
        </article>
      )}

      <ul className="flex flex-wrap justify-center gap-x-6 gap-y-2 pt-2">
        {copy.included.map((f) => (
          <li key={f} className="flex items-center gap-2 text-sm text-text-primary">
            <Check className="w-4 h-4 text-accent shrink-0" />
            <span>{f}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
