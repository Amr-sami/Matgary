// /reports — Server Component.
//
// Page shell + dictionary resolution on the server. Everything else
// (date range state, useSales/useReturns aggregation, print state,
// table, summary cards) lives in the ReportsPageBody client island.

import { Suspense } from "react";
import Link from "next/link";
import { headers } from "next/headers";
import { auth } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { ChevronLeft } from "@/lib/icons";
import { AppShell } from "@/components/layout/AppShell";
import { ReportsPageBody } from "@/components/reports/ReportsPageBody";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { getDictionary } from "@/lib/i18n/get-dictionary";
import { defaultLocale, isLocale } from "@/lib/i18n/config";

export default async function ReportsPage() {
  const hdrs = await headers();
  const raw = hdrs.get("x-locale");
  const locale = raw && isLocale(raw) ? raw : defaultLocale;
  const dict = await getDictionary(locale);
  const t = dict.app.reports;
  const links = dict.app.periodReports.links;
  const session = await auth();
  // Daily / weekly / monthly roll-ups carry profit + costs — same gate as /insights.
  const showPeriodReports = can(
    session?.user
      ? { role: session.user.role, permissions: session.user.permissions ?? [] }
      : null,
    "view_insights",
  );

  return (
    <AppShell title={t.title}>
      {showPeriodReports && (
        <nav
          aria-label={links.title}
          className="mb-4 flex flex-wrap items-center gap-2 text-sm"
        >
          <span className="text-text-secondary">{links.title}:</span>
          {(
            [
              ["/reports/daily", links.daily],
              ["/reports/weekly", links.weekly],
              ["/reports/monthly", links.monthly],
            ] as const
          ).map(([href, label]) => (
            <Link
              key={href}
              href={href}
              className="inline-flex items-center gap-1 h-8 px-3 rounded-lg border border-border bg-white text-text-primary hover:border-accent hover:text-accent"
            >
              {label}
              <ChevronLeft className="w-3.5 h-3.5 ltr:rotate-180" />
            </Link>
          ))}
        </nav>
      )}
      <Suspense fallback={<PageSkeleton chart rows={6} />}>
        <ReportsPageBody
          locale={locale}
          strings={{
            totalSales: t.totalSales,
            totalQty: t.totalQty,
            qtySuffix: t.qtySuffix,
            totalReturns: t.totalReturns,
            returnsSubtitle: t.returnsSubtitle,
            detailsHeading: t.detailsHeading,
          }}
        />
      </Suspense>
    </AppShell>
  );
}
