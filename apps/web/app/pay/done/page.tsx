import { headers } from "next/headers";
import Link from "next/link";

import { getDictionary } from "@/lib/i18n/get-dictionary";
import { defaultLocale, isLocale } from "@/lib/i18n/config";
import { parseCustomerReference } from "@/lib/payments/easykash";
import { processEasyKashPayment } from "@/lib/payments/easykash-settle";
import { ensureSubscription } from "@/lib/repo/subscriptions";

/**
 * /pay/done — where EasyKash sends the payer back (?status, customerReference,
 * providerRefNum). The query string is never trusted: the page asks EasyKash
 * itself about this reference (inquiry API) and activates the plan if it is
 * PAID — the same path as the signed callback, idempotent with it.
 */

export const dynamic = "force-dynamic";

export default async function PayDonePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = (await headers()).get("x-locale");
  const locale = raw && isLocale(raw) ? raw : defaultLocale;
  const dict = await getDictionary(locale);
  const t = dict.payLink;

  const sp = await searchParams;
  const ref = typeof sp.customerReference === "string" ? sp.customerReference : "";
  const parsed = parseCustomerReference(ref);

  let state: "paid" | "pending" | "failed" = "failed";
  let until: string | null = null;
  if (parsed) {
    const out = await processEasyKashPayment({ customerReference: ref }, { confirmViaInquiry: true }).catch(() => null);
    const sub = await ensureSubscription(parsed.tenantId).catch(() => null);
    const activeNow = sub?.status === "active" && sub.isAccessActive;
    if (out?.kind === "activated" || activeNow) {
      state = "paid";
      if (sub?.currentPeriodEndsAt) {
        until = sub.currentPeriodEndsAt.toLocaleDateString(locale === "ar" ? "ar-EG" : "en-GB", {
          day: "numeric",
          month: "long",
          year: "numeric",
        });
      }
    } else if (out?.kind === "ignored" && /NEW|PENDING/i.test(out.reason)) {
      state = "pending";
    }
  }

  const title = state === "paid" ? t.doneTitle : state === "pending" ? t.pendingTitle : t.failedTitle;
  const body =
    state === "paid"
      ? until
        ? t.doneBody.replace("{date}", until)
        : t.doneBodyNoDate
      : state === "pending"
        ? t.pendingBody
        : t.failedBody;

  return (
    <main dir={locale === "ar" ? "rtl" : "ltr"} className="min-h-screen bg-white flex items-center justify-center px-6">
      <div className="max-w-md w-full space-y-5">
        <p className="font-display font-black text-2xl text-accent">{t.brand}</p>
        <h1
          className={`font-display font-black text-4xl leading-tight ${state === "paid" ? "text-success" : "text-text-primary"}`}
        >
          {title}
        </h1>
        <p className="text-text-secondary leading-relaxed">{body}</p>
        <div className="flex flex-col gap-3 pt-2">
          <a
            href="matgary://"
            className="inline-flex items-center justify-center h-12 px-6 rounded-md bg-accent text-white font-bold"
          >
            {t.openApp}
          </a>
          <Link
            href={`/${locale}/login`}
            className="inline-flex items-center justify-center h-12 px-6 rounded-md border border-text-primary text-text-primary font-bold"
          >
            {t.openWeb}
          </Link>
        </div>
      </div>
    </main>
  );
}
