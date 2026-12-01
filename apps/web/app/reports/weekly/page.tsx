"use client";

// /reports/weekly?period=YYYY-Www — target of the "report.weekly" notification
// link (lib/repo/notifications.ts). Mirrors apps/mobile/src/app/(app)/reports/weekly.tsx.

import { use } from "react";
import { AppShell } from "@/components/layout/AppShell";
import { PeriodReport } from "@/components/reports/PeriodReport";
import { useDictionary } from "@/components/i18n/DictionaryProvider";

export default function WeeklyReportPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const t = useDictionary().app.periodReports;
  const raw = use(searchParams).period;
  const period = Array.isArray(raw) ? raw[0] : raw;
  return (
    <AppShell title={t.weeklyTitle}>
      <PeriodReport key={period ?? ""} kind="weekly" rawPeriod={period ?? null} />
    </AppShell>
  );
}
