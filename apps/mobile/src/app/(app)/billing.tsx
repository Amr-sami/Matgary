import { useCallback, useEffect, useMemo, useState } from "react";
import { AppState, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ApiError, me as meApi } from "@matgary/api-client";
import { CheckIcon as Check } from "phosphor-react-native/src/icons/Check";
import { LockSimpleIcon as Lock } from "phosphor-react-native/src/icons/LockSimple";

import { api } from "@/api/client";
import { Screen } from "@/components/layout/Screen";
import { BoldButton, BOLD_RADIUS } from "@/components/auth/Bold";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { SkeletonText } from "@/components/ui/skeleton";
import { money, shortDate } from "@/lib/format";
import { useSession } from "@/stores/session";
import { RTL_TEXT, directionStyle } from "@/theme/rtl";
import { colors, fonts, spacing } from "@/theme/tokens";
import { getLocale, t } from "@/i18n";

type Plan = meApi.BillingPlan;

/**
 * Subscription — one product with every feature, sold in six periods
 * (canvas "App — Subscription screen").
 *
 *   status card  → trial days left · active until · ended (view-only)
 *   plan list    → 1, 3, 6, 12, 24 months as one selectable list, the year
 *                  pre-selected; lifetime under it as the founders' anchor
 *   fixed button → "Subscribe — {total}" for the selected plan
 *
 * Prices and which plans are on sale come from /api/plans (platform_plans).
 * Employees see who manages billing, never prices.
 *
 * Purchase: the app never opens a payment page (App Store / Play rules on
 * digital subscriptions). The button asks the server to email the owner a
 * pay link with the chosen plan pre-selected (POST /api/billing/pay-link);
 * the owner pays on the web (EasyKash) and the app picks the new state up
 * when it comes back to the foreground.
 *
 * Also the landing page of the SUBSCRIPTION_REQUIRED wall: /api/billing/me is
 * the one read the server still answers there.
 */

const fmt = (n: number) => n.toLocaleString("en-US");

/** "يوم واحد" / "يومين" / "5 أيام" / "12 يوم" — Arabic agrees with the count. */
function daysPhrase(n: number): string {
  if (n === 1) return t("mobile.subscription.daysOne");
  if (n === 2) return t("mobile.subscription.daysTwo");
  if (n >= 3 && n <= 10) return t("mobile.subscription.daysFew", { n });
  return t("mobile.subscription.daysMany", { n });
}

const planName = (key: string) => t(`pricing.period.names.${key}`);

function payLinkErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.kind === "forbidden") return t("app.billing.ownerOnly");
    if (e.kind === "rateLimited") return t("mobile.subscription.sentTooMany");
  }
  return t("mobile.subscription.sentFailed");
}

type Mode = "trial" | "active" | "ended";

export default function BillingScreen() {
  const isOwner = useSession((s) => s.me?.isOwner ?? false);
  const refreshMe = useSession((s) => s.refreshMe);
  const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  /** Shown after a pay link was emailed: the plan and the (masked) address. */
  const [sent, setSent] = useState<{ plan: string; to: string } | null>(null);

  const billing = useQuery({
    queryKey: ["billing-me"],
    queryFn: () => meApi.getBilling(api),
    enabled: isOwner,
  });
  const plansQ = useQuery({
    queryKey: ["plans"],
    queryFn: () => meApi.listPlans(api),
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

  // The app never sells (App Store / Play rules): the button emails the owner
  // a pay link for the chosen plan, and payment happens on the web.
  const emailLink = useMutation({
    mutationFn: (plan: string) => meApi.requestPayLink(api, plan),
    onSuccess: ({ sentTo }, plan) => {
      setNotice(null);
      setSent({ plan, to: sentTo });
    },
    onError: (e) => setNotice({ tone: "err", text: payLinkErrorText(e) }),
  });

  const b = billing.data;
  const periodic = useMemo(
    () =>
      (plansQ.data ?? [])
        .filter((p) => p.purchasable && (p.periodMonths ?? 0) > 0)
        .sort((x, y) => (x.periodMonths ?? 0) - (y.periodMonths ?? 0)),
    [plansQ.data],
  );
  const lifetime = (plansQ.data ?? []).find((p) => p.purchasable && p.periodMonths === 0);

  const mode: Mode = !b
    ? "trial"
    : b.status === "trialing" && b.isAccessActive
      ? "trial"
      : b.isAccessActive && (b.status === "active" || b.status === "cancelled")
        ? "active"
        : "ended";
  const currentKey = mode === "active" ? b?.plan : null;
  // Default pick: the year — or, for someone already on the year, two years.
  const defaultPick = currentKey === "m12" ? "m24" : "m12";
  const selectedKey = picked ?? defaultPick;
  const all = lifetime ? [...periodic, lifetime] : periodic;
  const selected = all.find((p) => p.key === selectedKey) ?? all.find((p) => p.key === "m12") ?? all[0];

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

  const loading = (billing.isPending && !b) || (plansQ.isPending && !plansQ.data);

  const total = selected ? (selected.priceEgp ?? selected.monthlyEgp) : 0;
  const ctaLabel = !selected
    ? t("mobile.subscription.ctaSubscribe", { plan: "", total: "" })
    : mode === "active"
      ? t("mobile.subscription.ctaRenew", { plan: planName(selected.key), total: fmt(total) })
      : mode === "ended"
        ? t("mobile.subscription.ctaComeback", { total: fmt(total) })
        : t("mobile.subscription.ctaSubscribe", { plan: planName(selected.key), total: fmt(total) });
  const footer =
    b && selected && b.plan !== "lifetime" ? (
      <View style={styles.footerInner}>
        <BoldButton
          testID="subscription-cta"
          label={ctaLabel}
          onPress={() => { if (!emailLink.isPending) emailLink.mutate(selected.key); }}
          loading={emailLink.isPending}
        />
        <Text style={styles.footerNote}>{t("mobile.subscription.noteEmail")}</Text>
      </View>
    ) : undefined;

  return (
    <Screen
      title={t("mobile.subscription.title")}
      onRefresh={() => void Promise.all([refetchBilling(), plansQ.refetch()])}
      refreshing={billing.isRefetching}
      footer={footer}
    >
      {notice ? (
        <Pressable onPress={() => setNotice(null)} accessibilityRole="button">
          <Text style={[styles.notice, notice.tone === "ok" ? styles.noticeOk : styles.noticeErr]}>
            {notice.text}
          </Text>
        </Pressable>
      ) : null}

      {loading ? (
        <Card style={styles.loadingCard}>
          <SkeletonText lines={3} height={14} />
        </Card>
      ) : null}

      {billing.isError && !b ? <EmptyState compact title={t("app.common.errorRetry")} /> : null}

      {b ? <StatusCard b={b} mode={mode} /> : null}

      {b && all.length > 0 ? (
        <View>
          <Text style={styles.section}>
            {t(
              mode === "active"
                ? "mobile.subscription.sectionRenew"
                : mode === "ended"
                  ? "mobile.subscription.sectionComeback"
                  : "mobile.subscription.sectionPick",
            )}
          </Text>
          <View style={styles.list} accessibilityRole="radiogroup">
            {periodic.map((p) => (
              <PlanRow
                key={p.key}
                plan={p}
                selected={p.key === selected?.key}
                current={p.key === currentKey}
                onPress={() => setPicked(p.key)}
              />
            ))}
            {lifetime ? (
              <PlanRow
                plan={lifetime}
                selected={lifetime.key === selected?.key}
                current={lifetime.key === currentKey}
                onPress={() => setPicked(lifetime.key)}
              />
            ) : null}
          </View>

          <View style={styles.included}>
            {INCLUDED_KEYS.map((k) => (
              <View key={k} style={styles.includedItem}>
                <Check size={14} color={colors.accent} weight="bold" />
                <Text style={styles.includedText}>{t(`mobile.subscription.included.${k}`)}</Text>
              </View>
            ))}
          </View>

          <View style={styles.links}>
            <Text style={styles.vat}>{t("mobile.subscription.vatNote")}</Text>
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
          </View>
        </View>
      ) : null}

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
      <Modal visible={sent !== null} transparent animationType="fade" onRequestClose={() => setSent(null)} statusBarTranslucent>
        <View style={[styles.sentBackdrop, directionStyle(getLocale() === "ar")]}>
          <View style={styles.sentCard} testID="subscription-sent">
            <View style={styles.sentIcon}>
              <Check size={30} color={colors.successStrong} weight="bold" />
            </View>
            <Text style={styles.sentTitle}>{t("mobile.subscription.sentTitle")}</Text>
            <Text style={styles.sentBody}>
              {t("mobile.subscription.sentBody", { plan: sent ? planName(sent.plan) : "", email: sent?.to ?? "" })}
            </Text>
            <Text style={styles.sentHint}>{t("mobile.subscription.sentHint")}</Text>
            <View style={styles.sentActions}>
              <BoldButton label={t("mobile.subscription.sentOk")} onPress={() => setSent(null)} testID="subscription-sent-ok" />
            </View>
          </View>
        </View>
      </Modal>
    </Screen>
  );
}

const INCLUDED_KEYS = ["all", "unlimited", "ai", "updates"] as const;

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
    sub = t("mobile.subscription.trialSub");
    tone = colors.accent;
    bar = Math.max(4, Math.min(100, (days / 30) * 100));
  } else if (mode === "active") {
    const name = planName(b.plan);
    label =
      b.status === "cancelled"
        ? t("mobile.subscription.cancelledLabel", { plan: name })
        : t("mobile.subscription.activeLabel", { plan: name });
    value =
      b.plan === "lifetime"
        ? t("mobile.subscription.lifetimeValue")
        : b.currentPeriodEndsAt
          ? t("mobile.subscription.until", { date: shortDate(b.currentPeriodEndsAt) })
          : "";
    sub = b.plan === "lifetime" ? t("mobile.subscription.lifetimeSub") : t("mobile.subscription.activeSub");
    tone = colors.successStrong;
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

function PlanRow({
  plan,
  selected,
  current,
  onPress,
}: {
  plan: Plan;
  selected: boolean;
  current: boolean;
  onPress: () => void;
}) {
  const months = plan.periodMonths ?? 1;
  const total = plan.priceEgp ?? plan.monthlyEgp;
  const lifetime = months === 0;
  const perMonth = lifetime ? total : Math.round(total / months);
  const list = plan.listPriceEgp ?? null;
  const saving = list ? list - total : 0;

  // "instead of <struck price>" only when there is a struck price to show.
  const insteadOf = list ? ` ${t("pricing.period.insteadOf")} ` : "";
  const line1 = lifetime
    ? t("pricing.period.lifetimeEquals", { months: Math.round(total / 845) })
    : months === 1
      ? `${t("pricing.period.launchNote")}${list ? ` ·${insteadOf}` : ""}`
      : `${t("pricing.period.youPay", { total: fmt(total) })}${insteadOf}`;
  const savingLabel = t(`pricing.period.savingLabel.${plan.key}`);
  const hasSavingLabel = !savingLabel.startsWith("pricing.");
  const line2 = lifetime
    ? t("pricing.period.lifetimeScarcity")
    : saving > 0 && months > 1
      ? hasSavingLabel
        ? `${savingLabel} · ${t("pricing.period.save", { amount: fmt(saving) })}`
        : t("pricing.period.save", { amount: fmt(saving) })
      : "";
  const badge = plan.badge ? t(`pricing.period.badges.${plan.badge}`) : null;

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      testID={`plan-${plan.key}`}
      style={[styles.row, selected && styles.rowSelected]}
    >
      <View style={[styles.radio, selected && styles.radioOn]}>{selected ? <View style={styles.radioDot} /> : null}</View>
      <View style={styles.rowBody}>
        <View style={styles.rowTitleLine}>
          <Text style={styles.rowName}>{planName(plan.key)}</Text>
          {badge ? (
            <Text style={[styles.badge, plan.badge === "popular" ? styles.badgeFilled : styles.badgeOutline]}>
              {badge}
            </Text>
          ) : null}
          {current ? <Text style={[styles.badge, styles.badgeCurrent]}>{t("mobile.subscription.yourPlan")}</Text> : null}
        </View>
        <Text style={styles.rowLine}>
          {line1}
          {!lifetime && list ? <Text style={styles.strike}>{fmt(list)}</Text> : null}
        </Text>
        {line2 ? <Text style={[styles.rowLine, !lifetime && styles.rowSaving]}>{line2}</Text> : null}
      </View>
      <View style={styles.priceCol}>
        <Text style={styles.price}>{fmt(perMonth)}</Text>
        <Text style={styles.priceUnit}>
          {lifetime ? t("pricing.period.lifetimeOnce") : `${t("pricing.period.currency")}${t("pricing.period.perMonth")}`}
        </Text>
      </View>
    </Pressable>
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
