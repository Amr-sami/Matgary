import { useEffect, useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { XIcon as X } from "phosphor-react-native/src/icons/X";
import { PauseCircleIcon as PauseCircle } from "phosphor-react-native/src/icons/PauseCircle";

import { api } from "@/api/client";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { t, useLocale } from "@/i18n";
import { useBlocked } from "@/stores/blocked";
import { useInactiveSheet } from "@/stores/inactiveSheet";
import { directionStyle } from "@/theme/rtl";
import { useSession } from "@/stores/session";
import { colors, fonts, radius, spacing } from "@/theme/tokens";
import { RTL_TEXT } from "@/theme/rtl";

/**
 * "Your store is paused" sheet — shown while the subscription is inactive
 * (stores/inactiveSheet.ts says when). The store is READ-ONLY, not locked:
 * the X closes the sheet and the user keeps browsing; any write reopens it.
 *
 * Deliberately NOT a paywall (App Store 3.1.1, Google Play Payments §4): no
 * prices, no plans, no "subscribe/renew", no "check your email", no link to
 * the website. The server emails the owner a pay link on its own, outside
 * the app. Actions offered:
 *   - check again (re-reads /api/v1/me after the owner paid elsewhere)
 *   - contact support (WhatsApp if configured, otherwise email)
 * Sign out and account deletion stay where they always are (More, and
 * Settings → Security): the store is browsable, so App Store 5.1.1(v)
 * deletion remains reachable without crowding this sheet.
 */

export function InactiveSheet() {
  const router = useRouter();
  const visible = useInactiveSheet((s) => s.visible);
  const hide = useInactiveSheet((s) => s.hide);
  const insets = useSafeAreaInsets();
  const locale = useLocale((s) => s.locale);
  const status = useSession((s) => s.status);
  const me = useSession((s) => s.me);
  const refreshMe = useSession((s) => s.refreshMe);
  const isOwner = me?.user.role === "owner";

  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  // Only for a signed-in store that is actually inactive.
  const open = visible && status === "signedIn" && me?.tenant.subscriptionAccessActive === false;

  // Each opening starts clean: no leftover "still inactive" / error line.
  useEffect(() => {
    if (open) setMessage(null);
  }, [open]);

  async function handleCheckAgain() {
    setChecking(true);
    setMessage(null);
    try {
      // The wall lives in the access token (`sub_ok`): re-mint it from the DB
      // first, then re-read /me.
      await api.forceRefresh().catch(() => {});
      await refreshMe();
      const now = useSession.getState().me;
      if (now?.tenant.subscriptionAccessActive) {
        useBlocked.setState({ current: null, last: null });
        hide();
        return;
      }
      setMessage(t("mobile.accountInactive.stillInactive"));
    } catch {
      setMessage(t("app.common.errorRetry"));
    } finally {
      setChecking(false);
    }
  }

  // In-app support form (app/(app)/support.tsx): subject + message, sent
  // to the support inbox by the server; replies come by email. Plain
  // support — the app never asks for payment here (App Store 3.1.1).
  function handleContact() {
    hide();
    router.push("/support");
  }

  const busy = checking;

  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={hide} statusBarTranslucent>
      <View style={[styles.backdrop, directionStyle(locale === "ar")]}>
      <ScrollView
        contentContainerStyle={[styles.center, { paddingTop: insets.top + spacing.xl, paddingBottom: insets.bottom + spacing.xl }]}
        keyboardShouldPersistTaps="handled"
      >
        <Card style={styles.card}>
          <Pressable
            onPress={hide}
            hitSlop={10}
            style={styles.close}
            accessibilityRole="button"
            accessibilityLabel={t("mobile.accountInactive.close")}
            testID="account-inactive-close"
          >
            <X size={22} color={colors.textSecondary} />
          </Pressable>
          <View style={styles.iconWrap}>
            <PauseCircle size={30} color={colors.danger} weight="bold" />
          </View>
          <Text style={styles.title} testID="account-inactive-title">
            {t("mobile.accountInactive.title")}
          </Text>
          <Text style={styles.message}>{t("mobile.accountInactive.body")}</Text>
          {!isOwner ? <Text style={styles.message}>{t("mobile.accountInactive.staffBody")}</Text> : null}

          <View style={styles.footer}>
            <Button
              testID="account-inactive-check"
              label={t("mobile.accountInactive.checkAgain")}
              onPress={() => void handleCheckAgain()}
              loading={checking}
              disabled={busy}
              style={styles.action}
            />
            <Button
              variant="outline"
              label={t("mobile.accountInactive.contact")}
              onPress={handleContact}
              disabled={busy}
              style={styles.action}
            />
            {message ? (
              <Text style={styles.note} accessibilityLiveRegion="polite">
                {message}
              </Text>
            ) : null}
          </View>
        </Card>

      </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(18,18,24,0.6)" },
  center: { flexGrow: 1, justifyContent: "center", paddingHorizontal: spacing.lg, gap: spacing.lg },
  close: { position: "absolute", top: spacing.md, end: spacing.md, padding: 4, zIndex: 1 },
  card: { alignItems: "center", gap: spacing.md, paddingVertical: spacing.xxl },
  iconWrap: {
    width: 56,
    height: 56,
    borderRadius: radius.full,
    backgroundColor: colors.dangerLight,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: spacing.xs,
  },
  title: { fontFamily: fonts.bold, fontSize: 22, color: colors.text, textAlign: "center" },
  message: {
    fontFamily: fonts.regular,
    fontSize: 15,
    lineHeight: 24,
    color: colors.textSecondary,
    textAlign: "center",
  },
  footer: { alignSelf: "stretch", gap: spacing.sm, marginTop: spacing.md },
  action: { alignSelf: "stretch" },
  note: { fontFamily: fonts.medium, fontSize: 13, color: colors.textSecondary, textAlign: "center" },
});
