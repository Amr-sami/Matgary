import { Modal, Pressable, StyleSheet, Text, View } from "react-native";

import { BoldHeading } from "@/components/auth/Bold";
import { DialogLayer } from "@/components/ui/DialogHost";
import { getLocale } from "@/i18n";
import { RTL_TEXT, directionStyle } from "@/theme/rtl";
import { colors, fonts, spacing } from "@/theme/tokens";

/** Scrim behind every app popup (same as the first-visit guide). */
export const POPUP_DIM = "rgba(18,18,24,0.64)";

/**
 * The app's own centred popup: dimmed backdrop, white card, Bold heading,
 * body, a primary accent button and an optional outlined secondary one.
 * It is the first-visit guide's intro/done card, shared so every in-app
 * prompt looks the same instead of falling back to the OS alert.
 *
 * `PopupCard` is the bare card for callers that already own a Modal (the
 * guide); `AppPopup` wraps it in its own transparent Modal.
 */
export interface PopupCardProps {
  title: string;
  body: string;
  primary: string;
  onPrimary: () => void;
  secondary?: string;
  onSecondary?: () => void;
  testID?: string;
}

export function PopupCard({ title, body, primary, onPrimary, secondary, onSecondary, testID }: PopupCardProps) {
  return (
    <View style={[styles.fill, styles.center, { backgroundColor: POPUP_DIM }]}>
      <View style={styles.card} testID={testID}>
        <BoldHeading size={40}>{title}</BoldHeading>
        <Text style={styles.body}>{body}</Text>
        <Pressable
          testID={testID ? `${testID}-primary` : "guide-primary"}
          onPress={onPrimary}
          accessibilityRole="button"
          style={({ pressed }) => [styles.primary, pressed && { backgroundColor: colors.accentPressed }]}
        >
          <Text style={styles.primaryText}>{primary}</Text>
        </Pressable>
        {secondary && onSecondary ? (
          <Pressable
            testID={testID ? `${testID}-secondary` : "guide-later"}
            onPress={onSecondary}
            accessibilityRole="button"
            style={styles.secondary}
          >
            <Text style={styles.secondaryText}>{secondary}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

export function AppPopup({
  visible,
  onRequestClose,
  ...card
}: PopupCardProps & { visible: boolean; onRequestClose: () => void }) {
  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent onRequestClose={onRequestClose}>
      <View style={[styles.fill, directionStyle(getLocale() === "ar")]}>
        <PopupCard {...card} />
        {/* A dialog raised while this popup is up draws inside its window. */}
        <DialogLayer />
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
  center: { justifyContent: "center", paddingHorizontal: spacing.lg },
  card: { backgroundColor: "#FFFFFF", borderRadius: 6, paddingHorizontal: 22, paddingVertical: 24, gap: 10 },
  body: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 14, lineHeight: 24, color: colors.textSecondary },
  primary: {
    height: 52,
    borderRadius: 6,
    backgroundColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 8,
  },
  primaryText: { fontFamily: fonts.bold, fontSize: 16, color: colors.onAccent },
  secondary: {
    height: 52,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: colors.text,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryText: { fontFamily: fonts.bold, fontSize: 16, color: colors.text },
});
