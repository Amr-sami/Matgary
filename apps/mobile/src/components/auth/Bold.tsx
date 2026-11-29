import { useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type ViewStyle,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ArrowLeftIcon as ArrowLeft } from "phosphor-react-native/src/icons/ArrowLeft";
import { ArrowRightIcon as ArrowRight } from "phosphor-react-native/src/icons/ArrowRight";
import { EyeIcon as Eye } from "phosphor-react-native/src/icons/Eye";
import { EyeSlashIcon as EyeSlash } from "phosphor-react-native/src/icons/EyeSlash";

import { LanguagePill } from "@/components/ui/LanguagePill";
import { t, useLocale } from "@/i18n";
import { RTL_TEXT } from "@/theme/rtl";
import { MIN_TOUCH, colors, fonts, spacing } from "@/theme/tokens";

/**
 * "Bold type" — the shared pieces of the welcome / sign-in / sign-up /
 * onboarding-tour screens (canvas Direction 4).
 *
 * The look is carried by type, not decoration: very large Cairo Black
 * headings, underline-only fields, square-ish 6px buttons, and no tinted
 * fills behind icons or chips. The only full-colour surface is the welcome
 * screen itself.
 *
 * Direction: every row here relies on the root Yoga direction (theme/rtl.ts),
 * so nothing reads the locale into a StyleSheet. The two exceptions are
 * resolved at render time: TextInput alignment (physical, see Field.tsx) and
 * the arrow glyphs, which must point the reading way.
 */

export const BOLD_RADIUS = 6;
const BUTTON_HEIGHT = 56;

/** Full-height screen frame: safe area, keyboard avoidance, 24px gutters. */
export function BoldScreen({
  children,
  tone = "light",
  footer,
}: {
  children: ReactNode;
  tone?: "light" | "accent";
  /** Pinned under the scrolling content (primary actions). */
  footer?: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const bg = tone === "accent" ? colors.accent : colors.bg;
  return (
    <View style={[styles.root, { backgroundColor: bg }]}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView
          style={styles.flex}
          contentContainerStyle={[styles.content, { paddingTop: insets.top + spacing.sm }]}
          keyboardShouldPersistTaps="handled"
        >
          {children}
        </ScrollView>
        {footer ? (
          <View style={[styles.footer, { paddingBottom: insets.bottom + spacing.lg }]}>{footer}</View>
        ) : (
          <View style={{ height: insets.bottom }} />
        )}
      </KeyboardAvoidingView>
    </View>
  );
}

/** The arrow that points "back" in the current reading direction. */
export function BackArrow({ color = colors.text, size = 24 }: { color?: string; size?: number }) {
  const rtl = useLocale((s) => s.locale) === "ar";
  return rtl ? <ArrowRight size={size} color={color} /> : <ArrowLeft size={size} color={color} />;
}

/** The arrow that points "forward" in the current reading direction. */
export function NextArrow({ color = colors.accent, size = 20 }: { color?: string; size?: number }) {
  const rtl = useLocale((s) => s.locale) === "ar";
  return rtl ? (
    <ArrowLeft size={size} color={color} weight="bold" />
  ) : (
    <ArrowRight size={size} color={color} weight="bold" />
  );
}

/** Top row: back arrow + "01 / 02" counter at the start, language pill at the end. */
export function BoldTop({
  onBack,
  counter,
  end,
  testIDBack,
}: {
  onBack?: () => void;
  counter?: string;
  /** Replaces the language pill (e.g. a "Skip" link on tour slides). */
  end?: ReactNode;
  testIDBack?: string;
}) {
  return (
    <View style={styles.top}>
      <View style={styles.topStart}>
        {onBack ? (
          <Pressable
            onPress={onBack}
            hitSlop={8}
            style={styles.iconBtn}
            accessibilityRole="button"
            accessibilityLabel={t("mobile.bold.back")}
            testID={testIDBack}
          >
            <BackArrow />
          </Pressable>
        ) : null}
        {counter ? <Text style={styles.counter}>{counter}</Text> : null}
      </View>
      {end ?? <LanguagePill />}
    </View>
  );
}

export function BoldHeading({
  children,
  size = 46,
  color = colors.text,
  style,
}: {
  children: ReactNode;
  size?: number;
  color?: string;
  style?: StyleProp<ViewStyle>;
}) {
  // Cairo's Arabic marks (hamza, shadda, the tall alef/lam) rise well above
  // the Latin cap height; at a tight line height iOS clips the first line's
  // top. Arabic gets the taller line; English keeps the dense display look.
  // Resolved at render time from the locale, never in the StyleSheet.
  const rtl = useLocale((s) => s.locale) === "ar";
  // Cairo's Latin caps/ascenders also sit above a tight line box (the top of
  // "S", "W", "h" was cut), so English gets room too — less than Arabic.
  const lineHeight = Math.round(size * (rtl ? 1.55 : 1.32));
  return (
    <View style={style}>
      <Text
        accessibilityRole="header"
        style={[styles.heading, { fontSize: size, lineHeight, color, paddingTop: Math.round(size * (rtl ? 0.08 : 0.06)) }]}
      >
        {children}
      </Text>
    </View>
  );
}

export function BoldBody({ children, color = colors.textSecondary }: { children: ReactNode; color?: string }) {
  return <Text style={[styles.body, { color }]}>{children}</Text>;
}

type Variant = "primary" | "outline" | "white" | "outlineWhite";

export function BoldButton({
  label,
  onPress,
  variant = "primary",
  loading = false,
  disabled = false,
  testID,
}: {
  label: string;
  onPress: () => void;
  variant?: Variant;
  loading?: boolean;
  disabled?: boolean;
  testID?: string;
}) {
  const v = VARIANTS[variant];
  const off = disabled || loading;
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={off}
      accessibilityRole="button"
      accessibilityState={{ disabled: off, busy: loading }}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: v.bg, borderColor: v.border, borderWidth: v.border ? 1 : 0 },
        pressed && { opacity: 0.85 },
        disabled && !loading && styles.disabled,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={v.fg} />
      ) : (
        <Text numberOfLines={1} style={[styles.buttonLabel, { color: v.fg }]}>
          {label}
        </Text>
      )}
    </Pressable>
  );
}

const VARIANTS: Record<Variant, { bg: string; fg: string; border?: string }> = {
  primary: { bg: colors.accent, fg: colors.onAccent },
  outline: { bg: "transparent", fg: colors.text, border: colors.text },
  white: { bg: "#FFFFFF", fg: colors.accent },
  outlineWhite: { bg: "transparent", fg: "#FFFFFF", border: "rgba(255,255,255,0.7)" },
};

/** A plain text action (links under forms, "Skip"). */
export function BoldLink({
  label,
  onPress,
  color = colors.accent,
  testID,
  disabled,
  center,
}: {
  label: string;
  onPress: () => void;
  color?: string;
  testID?: string;
  disabled?: boolean;
  center?: boolean;
}) {
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      disabled={disabled}
      hitSlop={6}
      accessibilityRole="button"
      style={[styles.link, center && { alignItems: "center" }]}
    >
      <Text style={[styles.linkText, { color }]}>{label}</Text>
    </Pressable>
  );
}

interface BoldFieldProps extends Omit<TextInputProps, "style"> {
  label: string;
  /** Latin-only values (email, handle, codes): LTR run, physical left. */
  ltr?: boolean;
  secure?: boolean;
  hint?: ReactNode;
}

/** Label above, big value, underline only. Focus thickens the line to blue. */
export function BoldField({ label, ltr = false, secure = false, hint, ...props }: BoldFieldProps) {
  const [focused, setFocused] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const rtl = useLocale((s) => s.locale) === "ar";
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel} testID={props.testID ? `${props.testID}-label` : undefined}>
        {label}
      </Text>
      <View style={[styles.fieldLine, focused && styles.fieldLineFocused]}>
        <TextInput
          {...props}
          secureTextEntry={secure && !revealed}
          onFocus={(e) => {
            setFocused(true);
            props.onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            props.onBlur?.(e);
          }}
          placeholderTextColor="#B0AAA0"
          cursorColor={colors.accent}
          selectionColor={colors.accent}
          style={[
            styles.input,
            { textAlign: ltr ? "left" : rtl ? "right" : "left" },
            ltr && { writingDirection: "ltr" },
          ]}
        />
        {secure ? (
          <Pressable
            onPress={() => setRevealed((v) => !v)}
            hitSlop={8}
            style={styles.eye}
            testID={props.testID ? `${props.testID}-eye` : undefined}
            accessibilityRole="button"
            accessibilityLabel={revealed ? t("mobile.a11y.hidePassword") : t("mobile.a11y.showPassword")}
          >
            {revealed ? <EyeSlash size={22} color={colors.textSecondary} /> : <Eye size={22} color={colors.textSecondary} />}
          </Pressable>
        ) : null}
      </View>
      {typeof hint === "string" ? <Text style={styles.hint}>{hint}</Text> : hint}
    </View>
  );
}

export function BoldHint({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "ok" | "bad" }) {
  const color = tone === "ok" ? colors.successStrong : tone === "bad" ? colors.danger : colors.textSecondary;
  return <Text style={[styles.hint, { color }]}>{children}</Text>;
}

/** Errors read as plain red text under the form — no tinted box. */
export function BoldError({ children, testID }: { children: ReactNode; testID?: string }) {
  return (
    <Text testID={testID} accessibilityLiveRegion="polite" style={styles.error}>
      {children}
    </Text>
  );
}

/**
 * The brand wordmark, from the real asset. `tone="white"` is the same artwork
 * recoloured white for the blue welcome screen (assets/images/logo-*-white.png).
 */
export function BoldLogo({ tone = "brand", height = 40 }: { tone?: "brand" | "white"; height?: number }) {
  const locale = useLocale((s) => s.locale);
  const src =
    tone === "white"
      ? locale === "en"
        ? require("@/assets/images/logo-en-white.png")
        : require("@/assets/images/logo-ar-white.png")
      : locale === "en"
        ? require("@/assets/images/logo-en.png")
        : require("@/assets/images/logo-ar.png");
  // The source is a 1080² square with the mark centred in a wide band; crop
  // to a 4:1 box exactly as components/Logo.tsx does.
  return (
    <View style={{ width: height * 4, height, overflow: "hidden" }}>
      <Image
        source={src}
        resizeMode="cover"
        style={{ width: "100%", height: "100%" }}
        accessibilityLabel={locale === "en" ? "TheStoro" : t("common.brand")}
      />
    </View>
  );
}

export const boldStyles = StyleSheet.create({
  gapLg: { height: spacing.xxl },
  stack: { gap: 28 },
  actions: { gap: spacing.sm + 2 },
});

const styles = StyleSheet.create({
  root: { flex: 1 },
  flex: { flex: 1 },
  content: { flexGrow: 1, paddingHorizontal: spacing.xxl, paddingBottom: spacing.xxl },
  footer: { paddingHorizontal: spacing.xxl, paddingTop: spacing.sm, gap: spacing.sm + 2 },
  top: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: MIN_TOUCH,
  },
  topStart: { flexDirection: "row", alignItems: "center", gap: 14 },
  iconBtn: { minWidth: MIN_TOUCH, minHeight: MIN_TOUCH, alignItems: "flex-start", justifyContent: "center" },
  counter: { fontFamily: fonts.bold, fontSize: 15, color: colors.text, writingDirection: "ltr" },
  heading: { ...RTL_TEXT, fontFamily: fonts.black, letterSpacing: -0.5 },
  body: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 16, lineHeight: 27 },
  button: {
    height: BUTTON_HEIGHT,
    borderRadius: BOLD_RADIUS,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: spacing.lg,
  },
  buttonLabel: { fontFamily: fonts.bold, fontSize: 16 },
  disabled: { opacity: 0.4 },
  link: { minHeight: MIN_TOUCH, justifyContent: "center" },
  linkText: { ...RTL_TEXT, fontFamily: fonts.bold, fontSize: 14 },
  field: { gap: 2 },
  fieldLabel: { ...RTL_TEXT, fontFamily: fonts.bold, fontSize: 13, color: colors.textSecondary },
  fieldLine: {
    flexDirection: "row",
    alignItems: "center",
    borderBottomWidth: 1,
    borderBottomColor: colors.text,
    minHeight: 52,
  },
  fieldLineFocused: { borderBottomWidth: 2, borderBottomColor: colors.accent },
  input: {
    flex: 1,
    fontFamily: fonts.bold,
    fontSize: 22,
    color: colors.text,
    paddingVertical: 6,
    paddingHorizontal: 0,
  },
  eye: { paddingHorizontal: 4, minHeight: MIN_TOUCH, justifyContent: "center" },
  hint: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 12, lineHeight: 19, color: colors.textSecondary, marginTop: 4 },
  error: { ...RTL_TEXT, fontFamily: fonts.semibold, fontSize: 14, lineHeight: 22, color: colors.danger },
});
