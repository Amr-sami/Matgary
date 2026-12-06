import { useEffect, useRef, useState } from "react";
import { Animated, Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import { colors, fonts, radius } from "@/theme/tokens";
import { normalizeDigitCode } from "@matgary/domain/validation/number-input";

/**
 * Six-box one-time-code input.
 *
 * One real TextInput sits invisibly over the boxes, so everything the OS does
 * for codes keeps working: paste, iOS "From Mail" autofill above the keyboard
 * (textContentType="oneTimeCode"), Android SMS/autofill hints, the number pad.
 * The boxes only draw its value. Digits always run left-to-right, also in
 * Arabic, because that is how the code is printed in the email.
 */
export function OtpInput({
  value,
  onChange,
  onComplete,
  length = 6,
  error = false,
  disabled = false,
  autoFocus = true,
  testID,
  accessibilityLabel,
}: {
  value: string;
  onChange: (v: string) => void;
  /** Called once when the last digit is entered (or a full code is pasted). */
  onComplete?: (code: string) => void;
  length?: number;
  error?: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  testID?: string;
  accessibilityLabel?: string;
}) {
  const input = useRef<TextInput>(null);
  const [focused, setFocused] = useState(false);
  const caret = useRef(new Animated.Value(1)).current;

  // Blinking caret in the active box.
  useEffect(() => {
    if (!focused) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(caret, { toValue: 0, duration: 500, useNativeDriver: true }),
        Animated.timing(caret, { toValue: 1, duration: 500, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [focused, caret]);

  const handle = (raw: string) => {
    // Fold Arabic/Persian digits (an Arabic number pad types ٠-٩): the old
    // \D strip deleted them, so the code could not be typed at all.
    const digits = normalizeDigitCode(raw).slice(0, length);
    onChange(digits);
    if (digits.length === length && value.length !== length) onComplete?.(digits);
  };

  const active = Math.min(value.length, length - 1);

  return (
    <Pressable
      onPress={() => input.current?.focus()}
      disabled={disabled}
      accessible={false}
      style={styles.wrap}
    >
      <View style={styles.row}>
        {Array.from({ length }, (_, i) => {
          const char = value[i] ?? "";
          const isActive = focused && i === active && !disabled;
          return (
            <View
              key={i}
              style={[
                styles.box,
                char ? styles.boxFilled : null,
                isActive ? styles.boxActive : null,
                error ? styles.boxError : null,
              ]}
            >
              {char ? (
                <Text style={[styles.digit, error && { color: colors.danger }]}>{char}</Text>
              ) : isActive ? (
                <Animated.View style={[styles.caret, { opacity: caret }]} />
              ) : null}
            </View>
          );
        })}
      </View>
      <TextInput
        ref={input}
        testID={testID}
        accessibilityLabel={accessibilityLabel}
        value={value}
        onChangeText={handle}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        editable={!disabled}
        autoFocus={autoFocus}
        keyboardType="number-pad"
        textContentType="oneTimeCode"
        autoComplete="one-time-code"
        maxLength={length}
        caretHidden
        contextMenuHidden={false}
        selectionColor="transparent"
        style={styles.hidden}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "relative" },
  // Codes read left-to-right in both languages.
  row: { flexDirection: "row", direction: "ltr", justifyContent: "space-between", gap: 8 },
  box: {
    flex: 1,
    maxWidth: 56,
    height: 64,
    borderRadius: radius.lg,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.card,
    alignItems: "center",
    justifyContent: "center",
  },
  boxFilled: { borderColor: colors.text },
  boxActive: { borderColor: colors.accent, borderWidth: 2 },
  boxError: { borderColor: colors.danger },
  digit: { fontFamily: fonts.bold, fontSize: 28, color: colors.text, includeFontPadding: false },
  caret: { width: 2, height: 28, borderRadius: 1, backgroundColor: colors.accent },
  // Covers the boxes so taps, long-press paste and autofill land on it.
  hidden: {
    position: "absolute", top: 0, left: 0, right: 0, bottom: 0,
    opacity: 0.015,
    color: "transparent",
    fontSize: 1,
  },
});
