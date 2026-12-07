"use client";

// /reports/daily?period=YYYY-MM-DD — target of the "report.daily" notification
// link (app/api/cron/reports-tick). Mirrors apps/mobile/src/app/(app)/reports/daily.tsx.

import { use } from "react";
import { AppShell } from "@/components/layout/AppShell";
import { PeriodReport } from "@/components/reports/PeriodReport";
import { useDictionary } from "@/components/i18n/DictionaryProvider";

export default function DailyReportPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const t = useDictionary().app.periodReports;
  const raw = use(searchParams).period;
  const period = Array.isArray(raw) ? raw[0] : raw;
  return (
    <AppShell title={t.dailyTitle}>
      <PeriodReport key={period ?? ""} kind="daily" rawPeriod={period ?? null} />
    </AppShell>
  );
}
