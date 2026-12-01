import { StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { createMMKV } from "react-native-mmkv";
import { SparkleIcon as Sparkle } from "phosphor-react-native/src/icons/Sparkle";

import { BoldButton, BoldLink } from "@/components/auth/Bold";
import { t } from "@/i18n";
import { RTL_TEXT } from "@/theme/rtl";
import { colors, fonts, radius, spacing } from "@/theme/tokens";

/**
 * One-time disclosure + consent before the AI assistant sends anything
 * (App Store 5.1.2(i): "clearly disclose where personal data will be shared
 * with third parties, including with third-party AI, and obtain explicit
 * permission before doing so"). Also the Play prominent-disclosure pattern.
 * Bump CONSENT_VERSION when the providers or the data sent change, so every
 * user is asked again.
 */
const CONSENT_VERSION = "2026-12-01";
const store = createMMKV({ id: "ai-consent" });
const key = (userId: string | null) => `consent:${CONSENT_VERSION}:${userId ?? "anon"}`;

export function hasAiConsent(userId: string | null): boolean {
  return store.getBoolean(key(userId)) === true;
}

export function AiConsent({ userId, onAccept }: { userId: string | null; onAccept: () => void }) {
  const insets = useSafeAreaInsets();
  const leave = () => (router.canGoBack() ? router.back() : router.replace("/"));
  // Providers are named in the privacy policy (section 9), linked below; voice
  // is covered by "sent" (typed or spoken).
  const points = ["sent", "noTraining"] as const;
  return (
    <View style={[styles.root, { paddingTop: insets.top + spacing.xxl, paddingBottom: insets.bottom + spacing.lg }]}>
      <View style={styles.body}>
        <View style={styles.icon}>
          <Sparkle size={28} color={colors.accent} weight="fill" />
        </View>
        <Text style={styles.title}>{t("mobile.aiConsent.title")}</Text>
        <Text style={styles.lead}>{t("mobile.aiConsent.lead")}</Text>
        <View style={styles.list}>
          {points.map((p) => (
            <View key={p} style={styles.item}>
              <View style={styles.dot} />
              <Text style={styles.itemText}>{t(`mobile.aiConsent.${p}`)}</Text>
            </View>
          ))}
        </View>
        <BoldLink
          label={t("mobile.aiConsent.privacy")}
          onPress={() => router.push({ pathname: "/legal/privacy", params: { from: "ai" } })}
        />
      </View>
      <View style={styles.actions}>
        <BoldButton
          testID="ai-consent-accept"
          label={t("mobile.aiConsent.accept")}
          onPress={() => {
            store.set(key(userId), true);
            onAccept();
          }}
        />
        <BoldLink label={t("mobile.aiConsent.decline")} onPress={leave} center testID="ai-consent-decline" />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg, paddingHorizontal: spacing.xxl, justifyContent: "space-between" },
  body: { gap: spacing.md },
  icon: {
    width: 56,
    height: 56,
    borderRadius: radius.full,
    borderWidth: 1.5,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  title: { ...RTL_TEXT, fontFamily: fonts.black, fontSize: 28, lineHeight: 42, color: colors.text },
  lead: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 16, lineHeight: 26, color: colors.textSecondary },
  list: { gap: spacing.md, marginVertical: spacing.sm },
  item: { flexDirection: "row", gap: spacing.sm, alignItems: "flex-start" },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.accent, marginTop: 10 },
  itemText: { ...RTL_TEXT, flex: 1, fontFamily: fonts.medium, fontSize: 15, lineHeight: 24, color: colors.text },
  actions: { gap: 4 },
});
