import { useEffect, useId, useState } from "react";
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useStore } from "zustand";

import { getLocale, t } from "@/i18n";
import {
  ROOT_HOST,
  currentDialog,
  dialogStore,
  dismissDialog,
  orderButtons,
  pressButton,
  registerDialogHost,
  setDialogOkLabel,
  topHost,
  unregisterDialogHost,
  variantFor,
  type DialogRequest,
} from "@/lib/dialog";
import { useAppLock } from "@/stores/appLock";
import { RTL_TEXT, directionStyle } from "@/theme/rtl";
import { colors, elevation, fonts, radius, spacing } from "@/theme/tokens";
import { fixedHeightInput } from "@/theme/input-metrics";

setDialogOkLabel(() => t("mobile.common.ok"));

/** Same scrim as AppPopup's POPUP_DIM (not imported: AppPopup hosts a DialogLayer). */
const DIALOG_DIM = "rgba(18,18,24,0.64)";

/**
 * Draws lib/dialog's current request when THIS host is the top-most one.
 *
 * Put `<DialogLayer />` as the last child inside every RN <Modal> surface that
 * can be open while a dialog is raised (Sheet, ScannerSheet, the app-lock
 * cover): it registers itself while mounted and draws an absolute overlay
 * inside that modal's window. The root layout mounts `<RootDialogHost />`,
 * which draws in its own transparent Modal when nothing else is open.
 */
export function DialogLayer({ hostId: fixedId }: { hostId?: string } = {}) {
  const autoId = useDialogHostId();
  const hostId = fixedId ?? autoId;
  useEffect(() => {
    registerDialogHost(hostId);
    return () => unregisterDialogHost(hostId);
  }, [hostId]);
  const req = useStore(dialogStore, (s) => (topHost(s) === hostId ? currentDialog(s) : null));
  // Android back inside a Modal goes to that Modal's onRequestClose, not to
  // BackHandler: the surface calls backForDialogHost(hostId) first there.

  if (!req) return null;
  return (
    <View style={[StyleSheet.absoluteFill, directionStyle(getLocale() === "ar")]}>
      <DialogCard key={req.id} req={req} />
    </View>
  );
}

/** A stable host id for a modal surface (pass it to DialogLayer and backForDialogHost). */
export function useDialogHostId(): string {
  return `host:${useId()}`;
}

/** The bottom host, mounted once in the root layout. */
export function RootDialogHost() {
  useEffect(() => {
    registerDialogHost(ROOT_HOST);
    return () => unregisterDialogHost(ROOT_HOST);
  }, []);
  const req = useStore(dialogStore, (s) => (topHost(s) === ROOT_HOST ? currentDialog(s) : null));
  // The app-lock cover is a root-presented Modal too; iOS cannot present this
  // one beside it. While locked the cover's own DialogLayer draws instead (or
  // the request waits in the queue until unlock).
  const locked = useAppLock((s) => s.locked);
  const visible = !!req && !locked;
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => (req ? dismissDialog(req.id) : undefined)}
    >
      {req ? (
        <View style={[StyleSheet.absoluteFill, directionStyle(getLocale() === "ar")]}>
          <DialogCard key={req.id} req={req} />
        </View>
      ) : null}
    </Modal>
  );
}

function DialogCard({ req }: { req: DialogRequest }) {
  const buttons = orderButtons(req.buttons);
  const [value, setValue] = useState(req.input?.defaultValue ?? "");
  return (
    <View style={styles.scrim}>
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={() => dismissDialog(req.id)}
        accessibilityLabel={t("app.common.close")}
        testID="app-dialog-backdrop"
      />
      <View style={styles.card} accessibilityViewIsModal accessibilityRole="alert" testID="app-dialog">
        <Text style={styles.title} accessibilityRole="header">
          {req.title}
        </Text>
        {req.message ? <Text style={styles.body}>{req.message}</Text> : null}
        {req.input ? (
          <TextInput
            value={value}
            onChangeText={setValue}
            placeholder={req.input.placeholder}
            placeholderTextColor={colors.textSecondary}
            autoFocus
            maxLength={500}
            style={[styles.input, { textAlign: getLocale() === "ar" ? "right" : "left" }]}
            testID="app-dialog-input"
          />
        ) : null}
        <View style={styles.actions}>
          {buttons.map((b, i) => {
            const variant = variantFor(b, req.buttons);
            return (
              <Pressable
                key={`${i}-${b.text ?? ""}`}
                onPress={() => pressButton(req.id, b, req.input ? value : undefined)}
                accessibilityRole="button"
                testID={b.style === "cancel" ? "app-dialog-cancel" : `app-dialog-action-${i}`}
                style={({ pressed }) => [
                  styles.button,
                  variant === "primary" && styles.primary,
                  variant === "danger" && styles.danger,
                  variant === "secondary" && styles.secondary,
                  pressed && variant === "primary" && { backgroundColor: colors.accentPressed },
                  pressed && variant === "danger" && { opacity: 0.85 },
                  pressed && variant === "secondary" && { backgroundColor: colors.accentLight },
                ]}
              >
                <Text
                  numberOfLines={2}
                  style={[styles.label, variant === "secondary" ? styles.labelSecondary : styles.labelOnFill]}
                >
                  {b.text ?? t("mobile.common.ok")}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  scrim: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: spacing.lg,
    backgroundColor: DIALOG_DIM,
  },
  card: {
    backgroundColor: colors.card,
    borderRadius: radius.xl,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.xl,
    gap: spacing.sm,
    ...elevation.modal,
  },
  title: { ...RTL_TEXT, fontFamily: fonts.bold, fontSize: 18, lineHeight: 30, color: colors.text },
  body: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 15, lineHeight: 25, color: colors.textSecondary },
  input: {
    ...fixedHeightInput(48, 15),
    paddingHorizontal: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    backgroundColor: colors.bg,
    fontFamily: fonts.regular,
    color: colors.text,
    marginTop: spacing.xs,
  },
  actions: { gap: spacing.sm, marginTop: spacing.md },
  button: {
    minHeight: 48,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  },
  primary: { backgroundColor: colors.accent },
  danger: { backgroundColor: colors.danger },
  secondary: { backgroundColor: colors.card, borderColor: colors.accent },
  label: { fontFamily: fonts.bold, fontSize: 16, textAlign: "center" },
  labelOnFill: { color: colors.onAccent },
  labelSecondary: { color: colors.accent },
});
