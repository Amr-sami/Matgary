import { Pressable, StyleSheet, Text } from "react-native";
import { PauseCircleIcon as PauseCircle } from "phosphor-react-native/src/icons/PauseCircle";

import { t } from "@/i18n";
import { useInactiveSheet } from "@/stores/inactiveSheet";
import { useSession } from "@/stores/session";
import { RTL_TEXT } from "@/theme/rtl";
import { colors, fonts, radius, spacing } from "@/theme/tokens";

/**
 * Thin "store paused · view only" strip shown at the top of Home while the
 * subscription is inactive. Tapping it reopens the InactiveSheet. Plain
 * state only — no price, no purchase prompt (App Store 3.1.1).
 */
export function ReadOnlyBanner() {
  const inactive = useSession((s) => s.me?.tenant.subscriptionAccessActive === false);
  const show = useInactiveSheet((s) => s.show);
  if (!inactive) return null;
  return (
    <Pressable
      onPress={show}
      accessibilityRole="button"
      testID="read-only-banner"
      style={({ pressed }) => [styles.bar, pressed && { opacity: 0.8 }]}
    >
      <PauseCircle size={18} color={colors.danger} weight="bold" />
      <Text style={styles.text} numberOfLines={1}>
        {t("mobile.accountInactive.banner")}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginHorizontal: spacing.lg,
    marginTop: spacing.sm,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.danger,
    backgroundColor: colors.bg,
  },
  text: { ...RTL_TEXT, flex: 1, fontFamily: fonts.semibold, fontSize: 14, color: colors.danger },
});
