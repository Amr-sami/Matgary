import { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { ApiError, reports } from "@matgary/api-client";

import { api } from "@/api/client";
import { t } from "@/i18n";
import { Screen } from "@/components/layout/Screen";
import { BackLink } from "@/components/ui/BackLink";
import { EmptyState } from "@/components/ui/EmptyState";
import { ReportBody } from "@/components/reports/ReportBody";
import { shortDate } from "@/lib/format";
import { errorText } from "@/lib/errors";
import { RTL_TEXT } from "@/theme/rtl";
import { colors, fonts, spacing } from "@/theme/tokens";
import {
  SkeletonChart,
  SkeletonListRow,
  SkeletonStatCard,
} from "@/components/ui/skeleton";

/**
 * Daily report — opened by a `report.daily` push tap (cron/reports-tick sends
 * `/reports/daily?period=YYYY-MM-DD`). Same shape as the weekly screen; the
 * authoritative payload is fetched on mount from GET /api/reports/daily.
 * Title + period render inline (no Screen title, no notification bell).
 */
export default function DailyReportScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ period?: string | string[] }>();
  const period = useMemo(() => {
    const raw = Array.isArray(params.period) ? params.period[0] : params.period;
    return (raw ?? defaultPeriod()).trim();
  }, [params.period]);

  const q = useQuery({
    queryKey: ["reports", "daily", period],
    queryFn: () => reports.getDaily(api, period),
  });

  const title = t("mobile.reports.daily.title");
  const subtitle = q.data?.window
    ? shortDate(q.data.window.from)
    : t("mobile.reports.loadingPeriod", { period });

  const header = (
    <View style={styles.header}>
      <BackLink label={t("mobile.reports.back")} onPress={() => router.navigate("/")} />
    </View>
  );

  return (
    <Screen header={header}>
      <View style={styles.titleBlock}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.subtitle}>{subtitle}</Text>
      </View>
      {q.isPending && !q.data ? (
        <>
          <SkeletonStatCard />
          <SkeletonChart height={180} />
          <SkeletonListRow count={3} avatarSize={0} trailingWidth={48} height={48} />
        </>
      ) : q.error ? (
        <EmptyState
          title={t("mobile.reports.error.title")}
          hint={
            q.error instanceof ApiError && q.error.status === 400
              ? t("mobile.reports.error.invalidPeriod")
              : errorText(q.error, t("mobile.reports.error.generic"))
          }
        />
      ) : !q.data ? (
        <EmptyState title={t("mobile.reports.error.notFound")} />
      ) : (
        <ReportBody overview={q.data.overview} />
      )}
    </Screen>
  );
}

function defaultPeriod(): string {
  // Yesterday — the last closed local day, what the cron reports on.
  const now = new Date();
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const styles = StyleSheet.create({
  header: { gap: spacing.xs, alignItems: "flex-start" },
  titleBlock: { gap: spacing.xs, marginBottom: spacing.md },
  title: { fontFamily: fonts.bold, fontSize: 28, color: colors.text, ...RTL_TEXT },
  subtitle: { fontFamily: fonts.regular, fontSize: 14, color: colors.textSecondary, ...RTL_TEXT },
});
