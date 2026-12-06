import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";

import {
  BoldButton,
  BoldError,
  BoldField,
  BoldHeading,
  BoldLink,
  BoldScreen,
  BoldTop,
  boldStyles,
} from "@/components/auth/Bold";
import { t } from "@/i18n";
import { useGoBack } from "@/lib/nav";
import { useSession } from "@/stores/session";
import { colors, fonts } from "@/theme/tokens";
import { AUTH } from "@/lib/field-rules";

/**
 * Sign in — "Bold type" direction (see components/auth/Bold.tsx).
 *
 * Reached from the welcome screen. Big two-line greeting, underline fields,
 * the primary action pinned to the bottom. The demo entry moved to the
 * welcome screen. Field labels and errors still come from `auth.login.*`, so
 * the wording matches the web.
 */
/** Module scope, so it survives remounts but not a reload. See the effect below. */
let autoLoginAttempted = false;

export default function LoginScreen() {
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");

  const signIn = useSession((s) => s.signIn);
  const goBack = useGoBack("/welcome");
  const signingIn = useSession((s) => s.signingIn);
  const error = useSession((s) => s.signInError);
  const challenge = useSession((s) => s.challenge);

  const canSubmit = identifier.trim().length >= 3 && password.length > 0;

  // The password was right and the account has 2FA on: the store holds the
  // one-shot challenge and the code screen takes over (doc 14 C7). Pushed,
  // not replaced, so "back to sign in" pops onto this form with its values.
  useEffect(() => {
    if (challenge) router.push("/two-factor");
  }, [challenge]);

  // Dev-only credential prefill.
  //
  // Two reasons this exists. First, the daily loop: retyping an Arabic-store
  // login on every reload is friction the team does not need. Second, the
  // simulator cannot be typed into from an automated test without granting the
  // terminal macOS Accessibility permission, so without this there is no way to
  // drive the signed-in screens in CI.
  //
  // Safe by construction: __DEV__ is false in any release build, so the whole
  // block is dead code Metro strips, and the values come from .env, which is
  // gitignored.
  useEffect(() => {
    if (!__DEV__) return;
    const devUser = process.env.EXPO_PUBLIC_DEV_IDENTIFIER;
    const devPass = process.env.EXPO_PUBLIC_DEV_PASSWORD;
    if (!devUser || !devPass) return;

    // Prefill is harmless on every mount — it only fills the fields.
    setIdentifier(devUser);
    setPassword(devPass);

    // Auto-submit is NOT. This screen mounts again the instant a user signs
    // out, so submitting on every mount makes signing out impossible: the
    // session is cleared, the login screen appears, and this effect logs
    // straight back in. Auto-login is a LAUNCH convenience, so it fires at most
    // once per JS runtime. A reload or a fresh launch resets the module and
    // gives it back; an explicit sign-out does not.
    if (process.env.EXPO_PUBLIC_DEV_AUTOLOGIN === "1" && !autoLoginAttempted) {
      autoLoginAttempted = true;
      void signIn(devUser, devPass);
    }
  }, [signIn]);

  const submit = () => {
    if (canSubmit && !signingIn) void signIn(identifier, password);
  };

  return (
    <BoldScreen
      footer={
        <>
          <BoldButton
            testID="login-submit"
            label={t("auth.login.submit")}
            loading={signingIn}
            disabled={!canSubmit}
            onPress={submit}
          />
          <Text style={styles.noAccount}>
            {t("mobile.bold.login.noAccount")}{" "}
            <Text
              style={styles.inlineLink}
              accessibilityRole="link"
              onPress={() => router.push("/signup")}
            >
              {t("mobile.bold.login.create")}
            </Text>
          </Text>
        </>
      }
    >
      <BoldTop onBack={goBack} testIDBack="login-back" />

      <BoldHeading style={styles.heading}>{t("mobile.bold.login.title")}</BoldHeading>

      <View style={[boldStyles.stack, styles.form]}>
        <BoldField
          label={t("auth.login.identifierLabel")}
          testID="login-identifier"
          maxLength={AUTH.IDENTIFIER_MAX}
          placeholder={t("auth.login.identifierPlaceholder")}
          value={identifier}
          onChangeText={setIdentifier}
          // Always Latin (e-mail or "cashier@store"): LTR run, caret at the end.
          // Select-all on focus so a retype replaces a prefilled value.
          ltr
          selectTextOnFocus
          autoCapitalize="none"
          autoCorrect={false}
          // NOT keyboardType="email-address": staff identifiers like
          // "cashier@amr-store" have no TLD and the email keyboard fights them.
          textContentType="username"
          returnKeyType="next"
        />
        <BoldField
          label={t("auth.login.passwordLabel")}
          testID="login-password"
          maxLength={AUTH.LOGIN_PASSWORD_MAX}
          selectTextOnFocus
          value={password}
          onChangeText={setPassword}
          secure
          autoCapitalize="none"
          textContentType="password"
          returnKeyType="go"
          onSubmitEditing={submit}
        />
      </View>

      <BoldLink label={t("auth.login.forgot")} onPress={() => router.push("/forgot-password")} />

      {error ? <BoldError>{error}</BoldError> : null}
    </BoldScreen>
  );
}

const styles = StyleSheet.create({
  heading: { marginTop: 28 },
  form: { marginTop: 36, marginBottom: 8 },
  noAccount: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 22,
    color: colors.textSecondary,
    textAlign: "center",
    marginTop: 6,
  },
  inlineLink: { fontFamily: fonts.bold, color: colors.accent },
});
