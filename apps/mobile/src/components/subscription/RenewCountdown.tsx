import { useEffect, useState } from "react";
import { Modal, StyleSheet, Text, View } from "react-native";
import { useIsFocused } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { createMMKV } from "react-native-mmkv";

import { me as meApi } from "@matgary/api-client";

import { api } from "@/api/client";
import { BoldButton, BOLD_RADIUS } from "@/components/auth/Bold";
import { getLocale, t, useLocale } from "@/i18n";
import { useGuide } from "@/stores/guide";
import { useSession } from "@/stores/session";
import { RTL_TEXT, directionStyle } from "@/theme/rtl";
import { colors, fonts, spacing } from "@/theme/tokens";
import { localToday } from "@/lib/day";

/**
 * Subscription countdown — a pop-up on Home once a day during the last ten
 * days of the free trial or of a paid period (EasyKash payments are prepaid
 * and never renew on their own, so every paid period ends too).
 *
 *   10 … 2 days → "X days left"   ·   1 → "last day" (ends within 24 hours)
 *
 * Owner only — staff can't pay. Never on top of the first-visit guide.
 * "See plans" opens /billing; "Later" hides it until tomorrow.
 */

export const COUNTDOWN_DAYS = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

const storage = createMMKV({ id: "subscription-countdown" });
// The device's calendar day ("later" hides it until local midnight, not UTC).
const todayKey = () => localToday();
const seenKey = (userId: string) => `shown-on:${userId}`;

/**
 * Days of access left, a part-day counting as a whole one — the same rounding
 * as the server's daysLeftInTrial, so the pop-up and /billing agree. 1 means
 * "ends within 24 hours" (the last day); 0 means it has already ended.
 */
export function daysUntil(end: string | null | undefined, now = Date.now()): number | null {
  if (!end) return null;
  const ms = new Date(end).getTime() - now;
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.ceil(ms / DAY_MS));
}

/** The date access stops for this subscription, or null (lifetime / unknown). */
function accessEnd(b: meApi.BillingMe): string | null {
  if (b.status === "trialing") return b.trialEndsAt;
  if (b.plan === "lifetime") return null;
  if (b.status === "active" || b.status === "cancelled" || b.status === "past_due") return b.currentPeriodEndsAt;
  return null;
}

/** The word under the big number — Arabic agrees with the count. */
function unitFor(n: number): string {
  if (n === 1) return t("mobile.countdown.unitLastDay");
  if (n === 2) return t("mobile.countdown.unitTwo");
  return t("mobile.countdown.unitMany");
}

export function RenewCountdown() {
  useLocale();
  const focused = useIsFocused();
  const me = useSession((s) => s.me);
  const guidePhase = useGuide((s) => s.phase);
  const isOwner = me?.user.role === "owner";
  const userId = me?.user.id;

  const billing = useQuery({
    queryKey: ["billing-me"],
    queryFn: () => meApi.getBilling(api),
    enabled: Boolean(isOwner),
    staleTime: 5 * 60 * 1000,
  });

  const [open, setOpen] = useState(false);
  const b = billing.data;
  const days = b ? daysUntil(accessEnd(b)) : null;
  // Ended (0) is the read-only wall's job, not this pop-up's.
  const inWindow = days !== null && days >= 1 && days <= COUNTDOWN_DAYS;

  useEffect(() => {
    if (!focused || !userId || !inWindow || guidePhase !== "idle") return;
    if (storage.getString(seenKey(userId)) === todayKey()) return;
    // Let Home settle first so the pop-up doesn't flash during navigation.
    const id = setTimeout(() => {
      storage.set(seenKey(userId), todayKey());
      setOpen(true);
    }, 900);
    return () => clearTimeout(id);
  }, [focused, userId, inWindow, guidePhase]);

  if (!b || days === null || !inWindow) return null;
  const trial = b.status === "trialing";
  const title =
    days === 1
      ? t(trial ? "mobile.countdown.lastDayTrial" : "mobile.countdown.lastDayPlan")
      : t(trial ? "mobile.countdown.endingTrial" : "mobile.countdown.endingPlan");

  const close = () => setOpen(false);

  return (
    <Modal visible={open && focused} transparent animationType="fade" onRequestClose={close} statusBarTranslucent>
      <View style={[styles.backdrop, directionStyle(getLocale() === "ar")]}>
        <View style={styles.card} testID="renew-countdown">
          <Text style={styles.count} testID="renew-countdown-days">
            {days}
          </Text>
          <Text style={styles.unit}>{unitFor(days)}</Text>
          <Text style={styles.title}>{title}</Text>
          <Text style={styles.body}>{t(trial ? "mobile.countdown.bodyTrial" : "mobile.countdown.bodyPlan")}</Text>
          {/* Informational only (App Store 3.1.1 / Play Payments): no plans,
              prices or "subscribe" button — the owner is emailed before the
              period ends and buys outside the app. */}
          <View style={styles.actions}>
            <BoldButton testID="renew-countdown-ok" label={t("mobile.countdown.ok")} onPress={close} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(18,18,24,0.6)",
    justifyContent: "center",
    paddingHorizontal: spacing.xxl,
  },
  card: {
    backgroundColor: colors.bg,
    borderRadius: BOLD_RADIUS,
    paddingHorizontal: spacing.xxl,
    paddingTop: spacing.xxl,
    paddingBottom: spacing.lg,
  },
  count: {
    ...RTL_TEXT,
    fontFamily: fonts.black,
    fontSize: 88,
    lineHeight: 104,
    color: colors.accent,
    writingDirection: "ltr",
  },
  unit: { ...RTL_TEXT, fontFamily: fonts.bold, fontSize: 15, color: colors.textSecondary, marginTop: -6 },
  title: { ...RTL_TEXT, fontFamily: fonts.black, fontSize: 26, lineHeight: 40, color: colors.text, marginTop: spacing.lg },
  body: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 15, lineHeight: 25, color: colors.textSecondary, marginTop: 6 },
  actions: { marginTop: spacing.xl, gap: 4 },
});
