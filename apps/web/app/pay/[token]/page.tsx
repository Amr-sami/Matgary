import { headers } from "next/headers";
import Link from "next/link";

import { getDictionary } from "@/lib/i18n/get-dictionary";
import { defaultLocale, isLocale } from "@/lib/i18n/config";
import { resolvePayLink } from "@/lib/billing/pay-links";
import { ensureSubscription } from "@/lib/repo/subscriptions";
import { getPlans } from "@/lib/plans";
import { isPeriodPlanKey, BASE_MONTHLY_EGP } from "@/lib/payments/plans";
import { PayClient } from "./PayClient";

/**
 * /pay/{token} — the page an emailed pay link opens. No sign-in: the link is
 * the authority (lib/billing/pay-links.ts). Shows only the store name, its
 * subscription status and the six plans; "Pay" starts EasyKash.
 */

export const dynamic = "force-dynamic";

export default async function PayPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = (await headers()).get("x-locale");
  const locale = raw && isLocale(raw) ? raw : defaultLocale;
  const dict = await getDictionary(locale);
  const t = dict.payLink;
  const { token } = await params;
  const sp = await searchParams;
  const picked = typeof sp.plan === "string" && isPeriodPlanKey(sp.plan) ? sp.plan : null;

  const link = await resolvePayLink(token);
  if (!link) {
    return (
      <main dir={locale === "ar" ? "rtl" : "ltr"} className="min-h-screen bg-white flex items-center justify-center px-6">
        <div className="max-w-md w-full space-y-4 text-start">
          <h1 className="font-display font-black text-3xl text-text-primary">{t.expiredTitle}</h1>
          <p className="text-text-secondary leading-relaxed">{t.expiredBody}</p>
          <Link
            href={`/${locale}/login`}
            className="inline-flex items-center justify-center h-12 px-6 rounded-md bg-accent text-white font-bold"
          >
            {t.signIn}
          </Link>
        </div>
      </main>
    );
  }

  const [sub, plans] = await Promise.all([ensureSubscription(link.tenantId), getPlans()]);
  const views = plans
    .filter((p) => p.purchasable && isPeriodPlanKey(p.key))
    .map((p) => ({
      key: p.key,
      periodMonths: p.periodMonths,
      priceEgp: p.priceEgp,
      listPriceEgp: p.listPriceEgp,
      badge: p.badge,
    }));

  const fmtDate = (d: Date) =>
    d.toLocaleDateString(locale === "ar" ? "ar-EG" : "en-GB", { day: "numeric", month: "long", year: "numeric" });
  const status =
    sub.status === "trialing" && sub.isAccessActive
      ? t.statusTrial.replace("{days}", String(sub.daysLeftInTrial ?? 0))
      : sub.isAccessActive && sub.currentPeriodEndsAt
        ? t.statusActive.replace("{date}", fmtDate(sub.currentPeriodEndsAt))
        : t.statusEnded;

  return (
    <PayClient
      token={token}
      locale={locale}
      storeName={link.storeName}
      status={status}
      ended={!sub.isAccessActive}
      plans={views}
      baseMonthlyEgp={BASE_MONTHLY_EGP}
      selectedKey={picked}
    />
  );
}
