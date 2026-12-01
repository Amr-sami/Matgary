import { useCallback, useEffect } from "react";
import { AppState, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { me as meApi } from "@matgary/api-client";
import { LockSimpleIcon as Lock } from "phosphor-react-native/src/icons/LockSimple";

import { api } from "@/api/client";
import { Screen } from "@/components/layout/Screen";
import { BOLD_RADIUS } from "@/components/auth/Bold";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { SkeletonText } from "@/components/ui/skeleton";
import { money, shortDate } from "@/lib/format";
import { useSession } from "@/stores/session";
import { RTL_TEXT } from "@/theme/rtl";
import { colors, fonts, spacing } from "@/theme/tokens";
import { t } from "@/i18n";

/**
 * Subscription status — read-only (App Store 3.1.1 / Google Play Payments).
 *
 * The app shows what the store has (plan, days left, end date, past
 * payments) and nothing that sells: no plans, no prices, no subscribe/renew
 * button, no "pay link" and no mention of where to pay. Choosing a plan and
 * paying happen outside the app — the server emails the owner before the
 * period ends (apps/web/lib/billing/reminders.ts) and the website sells.
 *
 * When access has ended the app does not land here any more: the
 * SUBSCRIPTION_REQUIRED wall goes to the neutral /account-inactive screen.
 */

/** "يوم واحد" / "يومين" / "5 أيام" / "12 يوم" — Arabic agrees with the count. */
function daysPhrase(n: number): string {
  if (n === 1) return t("mobile.subscription.daysOne");
  if (n === 2) return t("mobile.subscription.daysTwo");
  if (n >= 3 && n <= 10) return t("mobile.subscription.daysFew", { n });
  return t("mobile.subscription.daysMany", { n });
}

const planName = (key: string) => t(`pricing.period.names.${key}`);

/** Whole days from now until an ISO date (0 once it has passed). */
function daysUntil(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime() - Date.now();
  return Number.isFinite(ms) ? Math.max(0, Math.ceil(ms / 86_400_000)) : null;
}

type Mode = "trial" | "active" | "ended";

export default function BillingScreen() {
  const isOwner = useSession((s) => s.me?.isOwner ?? false);
  const refreshMe = useSession((s) => s.refreshMe);
  const billing = useQuery({
    queryKey: ["billing-me"],
    queryFn: () => meApi.getBilling(api),
    enabled: isOwner,
  });
  const refetchBilling = billing.refetch;

  /**
   * Back in the app (likely from paying in the browser). The wall lives in
   * the access token as `sub_ok`, so re-mint first (the refresh route reads
   * the DB), then re-read /me and the subscription.
   */
  const refreshAfterPayment = useCallback(async () => {
    await api.forceRefresh().catch(() => {});
    await Promise.all([refetchBilling(), refreshMe().catch(() => {})]);
  }, [refetchBilling, refreshMe]);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") void refreshAfterPayment();
    });
    return () => sub.remove();
  }, [refreshAfterPayment]);

  const b = billing.data;
  const mode: Mode = !b
    ? "trial"
    : b.status === "trialing" && b.isAccessActive
      ? "trial"
      : b.isAccessActive && (b.status === "active" || b.status === "cancelled")
        ? "active"
        : "ended";
  if (!isOwner) {
    return (
      <Screen title={t("mobile.subscription.title")}>
        <View style={styles.staff}>
          <View style={styles.staffIcon}>
            <Lock size={22} color={colors.text} />
          </View>
          <Text style={styles.staffTitle}>{t("mobile.subscription.staffTitle")}</Text>
          <Text style={styles.staffBody}>{t("mobile.subscription.staffBody")}</Text>
        </View>
      </Screen>
    );
  }

  const loading = billing.isPending && !b;

  return (
    <Screen
      title={t("mobile.subscription.title")}
      onRefresh={() => void refetchBilling()}
      refreshing={billing.isRefetching}
    >
      {loading ? (
        <Card style={styles.loadingCard}>
          <SkeletonText lines={3} height={14} />
        </Card>
      ) : null}

      {billing.isError && !b ? <EmptyState compact title={t("app.common.errorRetry")} /> : null}

      {b ? <StatusCard b={b} mode={mode} /> : null}

      {b && b.history.length > 0 ? (
        <Card title={t("app.billing.history.title")}>
          {b.history.map((h, i) => (
            <View key={h.id} style={[styles.historyRow, i > 0 && styles.historyDivider]}>
              <View style={styles.historyBody}>
                <Text style={styles.historyAmount}>{money(h.amountEgp)}</Text>
                <Text style={styles.historyHint}>{shortDate(h.settledAt ?? h.attemptedAt)}</Text>
              </View>
              <Text
                style={[
                  styles.historyStatus,
                  h.status === "succeeded"
                    ? styles.ok
                    : h.status === "failed"
                      ? styles.bad
                      : h.status === "pending"
                        ? styles.pending
                        : styles.neutral,
                ]}
              >
                {t(`app.billing.attemptStatus.${h.status}`)}
              </Text>
            </View>
          ))}
        </Card>
      ) : null}

      <View style={styles.linkRow}>
        <Text
          style={styles.link}
          accessibilityRole="link"
          onPress={() => router.push({ pathname: "/legal/terms", params: { from: "billing" } })}
        >
          {t("mobile.legal.termsLabel")}
        </Text>
        <Text
          style={styles.link}
          accessibilityRole="link"
          onPress={() => router.push({ pathname: "/legal/privacy", params: { from: "billing" } })}
        >
          {t("mobile.legal.privacyLabel")}
        </Text>
      </View>
    </Screen>
  );
}

function StatusCard({ b, mode }: { b: meApi.BillingMe; mode: Mode }) {
  let label: string;
  let value: string;
  let sub: string;
  let tone: string = colors.text;
  let bar: number | null = null;

  if (mode === "trial") {
    const days = b.daysLeftInTrial ?? 0;
    label = t("mobile.subscription.trialLabel");
    value = t("mobile.subscription.left", { days: daysPhrase(days) });
    sub = b.trialEndsAt
      ? t("mobile.subscription.trialEnds", { date: shortDate(b.trialEndsAt) })
      : t("mobile.subscription.trialSub");
    tone = colors.accent;
    bar = Math.max(4, Math.min(100, (days / 30) * 100));
  } else if (mode === "active") {
    const name = planName(b.plan);
    label =
      b.status === "cancelled"
        ? t("mobile.subscription.cancelledLabel", { plan: name })
        : t("mobile.subscription.activeLabel", { plan: name });
    const days = daysUntil(b.currentPeriodEndsAt);
    value =
      b.plan === "lifetime"
        ? t("mobile.subscription.lifetimeValue")
        : days !== null
          ? t("mobile.subscription.left", { days: daysPhrase(days) })
          : "";
    sub =
      b.plan === "lifetime"
        ? t("mobile.subscription.lifetimeSub")
        : b.currentPeriodEndsAt
          ? t("mobile.subscription.activeEnds", { date: shortDate(b.currentPeriodEndsAt) })
          : "";
    tone = colors.successStrong;
    // Share of the paid period left, measured against a 30-day month so a
    // fresh 1-month plan starts full and a long plan stays full until its
    // last month.
    if (days !== null && b.plan !== "lifetime") bar = Math.max(4, Math.min(100, (days / 30) * 100));
  } else {
    label = t(b.status === "past_due" ? "mobile.subscription.pastDueLabel" : "mobile.subscription.endedLabel");
    value = t("mobile.subscription.endedValue");
    sub = t("mobile.subscription.endedSub");
    tone = colors.danger;
  }

  const pendingAttempt = b.history[0]?.status === "pending";

  return (
    <View style={styles.status} testID="subscription-status">
      <View style={styles.statusTop}>
        <Text style={styles.statusLabel}>{label}</Text>
        <Text style={[styles.statusValue, { color: tone }]}>{value}</Text>
      </View>
      <Text style={styles.statusSub}>{sub}</Text>
      {pendingAttempt ? <Text style={styles.statusPending}>{t("mobile.billing.awaitingConfirmation")}</Text> : null}
      {bar !== null ? (
        <View style={styles.barTrack}>
          <View style={[styles.barFill, { width: `${bar}%`, backgroundColor: tone }]} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  notice: {
    ...RTL_TEXT,
    fontFamily: fonts.medium,
    fontSize: 13,
    paddingVertical: spacing.sm,
  },
  noticeOk: { color: colors.successStrong },
  noticeErr: { color: colors.danger },
  loadingCard: { minHeight: 120, alignItems: "center", justifyContent: "center" },

  status: { borderWidth: 1, borderColor: colors.text, borderRadius: BOLD_RADIUS, paddingHorizontal: 14, paddingVertical: 12 },
  statusTop: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", gap: spacing.sm },
  statusLabel: { ...RTL_TEXT, flexShrink: 1, fontFamily: fonts.bold, fontSize: 13, color: colors.textSecondary },
  statusValue: { fontFamily: fonts.extrabold, fontSize: 15 },
  statusSub: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 13, lineHeight: 21, color: colors.textSecondary, marginTop: 4 },
  statusPending: { ...RTL_TEXT, fontFamily: fonts.medium, fontSize: 12, color: colors.warning, marginTop: 4 },
  barTrack: { height: 4, borderRadius: 2, backgroundColor: colors.border, marginTop: 10, overflow: "hidden" },
  barFill: { height: "100%" },

  section: { ...RTL_TEXT, fontFamily: fonts.extrabold, fontSize: 13, color: colors.textSecondary, marginBottom: 2 },
  list: { gap: 8, marginTop: 6 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: BOLD_RADIUS,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  rowSelected: { borderWidth: 2, borderColor: colors.accent, paddingHorizontal: 11, paddingVertical: 9 },
  radio: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  radioOn: { borderColor: colors.accent },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.accent },
  rowBody: { flex: 1, minWidth: 0 },
  rowTitleLine: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  rowName: { ...RTL_TEXT, fontFamily: fonts.extrabold, fontSize: 16, lineHeight: 26, color: colors.text },
  badge: {
    fontFamily: fonts.extrabold,
    fontSize: 10,
    lineHeight: 16,
    paddingHorizontal: 7,
    borderRadius: 8,
    overflow: "hidden",
  },
  badgeFilled: { backgroundColor: colors.accent, color: "#FFFFFF" },
  badgeOutline: { borderWidth: 1, borderColor: colors.text, color: colors.text },
  badgeCurrent: { borderWidth: 1, borderColor: colors.successStrong, color: colors.successStrong },
  rowLine: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 12, lineHeight: 19, color: colors.textSecondary },
  rowSaving: { fontFamily: fonts.bold, color: colors.successStrong },
  strike: { textDecorationLine: "line-through", writingDirection: "ltr" },
  priceCol: { alignItems: "flex-end" },
  price: { fontFamily: fonts.extrabold, fontSize: 20, color: colors.text, writingDirection: "ltr", fontVariant: ["tabular-nums"] },
  priceUnit: { fontFamily: fonts.regular, fontSize: 11, color: colors.textSecondary },

  included: { flexDirection: "row", flexWrap: "wrap", gap: 6, columnGap: 14, marginTop: spacing.lg },
  includedItem: { flexDirection: "row", alignItems: "center", gap: 4 },
  includedText: { fontFamily: fonts.medium, fontSize: 12, color: colors.text },
  links: { marginTop: spacing.lg, gap: 6 },
  vat: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 11, lineHeight: 18, color: colors.textSecondary },
  linkRow: { flexDirection: "row", gap: spacing.lg },
  link: { fontFamily: fonts.bold, fontSize: 13, color: colors.accent },

  footerInner: { gap: 6 },
  footerNote: { fontFamily: fonts.regular, fontSize: 11, color: colors.textSecondary, textAlign: "center" },

  sentBackdrop: { flex: 1, backgroundColor: "rgba(18,18,24,0.6)", justifyContent: "center", paddingHorizontal: spacing.xxl },
  sentCard: { backgroundColor: colors.bg, borderRadius: BOLD_RADIUS, padding: spacing.xxl, gap: 10 },
  sentIcon: {
    width: 56,
    height: 56,
    borderRadius: 28,
    borderWidth: 2,
    borderColor: colors.successStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  sentTitle: { ...RTL_TEXT, fontFamily: fonts.black, fontSize: 28, lineHeight: 42, color: colors.text, marginTop: 4 },
  sentBody: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 15, lineHeight: 25, color: colors.text },
  sentHint: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 13, lineHeight: 21, color: colors.textSecondary },
  sentActions: { marginTop: spacing.md },

  staff: { marginTop: spacing.xl, alignItems: "flex-start", gap: 10 },
  staffIcon: {
    width: 44,
    height: 44,
    borderWidth: 1,
    borderColor: colors.text,
    borderRadius: BOLD_RADIUS,
    alignItems: "center",
    justifyContent: "center",
  },
  staffTitle: { ...RTL_TEXT, fontFamily: fonts.black, fontSize: 22, lineHeight: 34, color: colors.text },
  staffBody: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 14, lineHeight: 23, color: colors.textSecondary },

  historyRow: { flexDirection: "row", alignItems: "center", gap: spacing.md, paddingVertical: spacing.sm },
  historyDivider: { borderTopWidth: 1, borderTopColor: colors.border },
  historyBody: { flex: 1, minWidth: 0, gap: 2 },
  historyAmount: { ...RTL_TEXT, fontFamily: fonts.semibold, fontSize: 15, color: colors.text, fontVariant: ["tabular-nums"] },
  historyHint: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 12, color: colors.textSecondary },
  historyStatus: { ...RTL_TEXT, fontFamily: fonts.medium, fontSize: 13 },
  ok: { color: colors.successStrong },
  bad: { color: colors.danger },
  pending: { color: colors.warning },
  neutral: { color: colors.textSecondary },
});
