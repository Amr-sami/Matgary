"use client";

// /reports/monthly?period=YYYY-MM — target of the "report.monthly" notification
// link (lib/repo/notifications.ts). Mirrors apps/mobile/src/app/(app)/reports/monthly.tsx.

import { use } from "react";
import { AppShell } from "@/components/layout/AppShell";
import { PeriodReport } from "@/components/reports/PeriodReport";
import { useDictionary } from "@/components/i18n/DictionaryProvider";

export default function MonthlyReportPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const t = useDictionary().app.periodReports;
  const raw = use(searchParams).period;
  const period = Array.isArray(raw) ? raw[0] : raw;
  return (
    <AppShell title={t.monthlyTitle}>
      <PeriodReport key={period ?? ""} kind="monthly" rawPeriod={period ?? null} />
    </AppShell>
  );
}
