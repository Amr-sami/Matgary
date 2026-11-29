import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";

import { t } from "@/i18n";
import { api } from "@/api/client";
import {
  BoldBody,
  BoldButton,
  BoldError,
  BoldField,
  BoldHeading,
  BoldScreen,
  BoldTop,
} from "@/components/auth/Bold";
import { RTL_TEXT } from "@/theme/rtl";
import { colors, fonts } from "@/theme/tokens";

/**
 * Forgot password — "Bold type" direction (components/auth/Bold.tsx): big
 * two-line question, one underline field, the action pinned below; the sent
 * state swaps in "Check your inbox." with the address in its own LTR run.
 *
 * Every string is a t("auth.forgot.*") call evaluated at render, so the live
 * language switch applies on remount. Nothing is read at module scope — a
 * module-scope copy would have frozen the locale at first load.
 */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function ForgotPasswordScreen() {

  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [submittedEmail, setSubmittedEmail] = useState("");
  const [error, setError] = useState<string | null>(null);

  const canSubmit = EMAIL_RE.test(email.trim().toLowerCase());

  const goToLogin = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/login");
  };

  const onSubmit = async () => {
    if (!canSubmit || busy) return;
    const value = email.trim().toLowerCase();
    setError(null);
    setBusy(true);
    try {
      // /api/account/password/forgot is listed in middleware.ts PUBLIC_PATHS,
      // so it answers without a session — no cookie, no CSRF token, no
      // browser. It always replies 200 `{ ok: true }`, even for an unknown
      // address and even when rate-limited, so the response cannot be used to
      // find out which emails are registered. That is why there is no "no such
      // account" branch here: the server refuses to tell us.
      await api.request<{ ok: true }>("/api/account/password/forgot", {
        method: "POST",
        body: { email: value },
        auth: false,
        noBranch: true,
      });
      setSubmittedEmail(value);
      setSubmitted(true);
    } catch {
      // The only failures left are transport ones (offline, timeout) and a 400
      // whose body carries an English zod message. Neither is worth showing
      // raw on an Arabic-first screen, so both land on the dictionary's
      // generic string.
      setError(t("auth.forgot.errors.generic"));
    } finally {
      setBusy(false);
    }
  };

  // The email is spliced into the success line as its own run so it stays LTR
  // inside an Arabic paragraph — otherwise the address reorders and reads back
  // wrong, which is exactly the thing the user is checking it for. t() is
  // called WITHOUT vars on purpose: that leaves the raw "{email}" placeholder
  // in place so the template can be split around it instead of interpolated.
  const [successBefore, successAfter] = t("auth.forgot.successTitleWithEmail").split("{email}");

  return (
    <BoldScreen
      footer={
        submitted ? (
          <BoldButton label={t("auth.forgot.backToLogin")} variant="outline" onPress={goToLogin} />
        ) : (
          <BoldButton
            testID="forgot-submit"
            label={t("auth.forgot.submit")}
            loading={busy}
            disabled={!canSubmit}
            onPress={() => void onSubmit()}
          />
        )
      }
    >
      <BoldTop onBack={goToLogin} testIDBack="forgot-back" />

      {submitted ? (
        <View accessibilityLiveRegion="polite">
          <BoldHeading style={styles.heading}>{t("mobile.bold.forgot.sentTitle")}</BoldHeading>
          <Text style={styles.successText}>
            {successBefore}
            <Text style={styles.successEmail}>{submittedEmail}</Text>
            {successAfter ?? ""}
          </Text>
          <View style={styles.note}>
            <BoldBody>{t("auth.forgot.successNote")}</BoldBody>
          </View>
        </View>
      ) : (
        <>
          <BoldHeading style={styles.heading}>{t("mobile.bold.forgot.title")}</BoldHeading>
          <View style={styles.sub}>
            <BoldBody>{t("auth.forgot.subhead")}</BoldBody>
          </View>
          <View style={styles.form}>
            <BoldField
              label={t("auth.forgot.emailLabel")}
              testID="forgot-email"
              placeholder={t("auth.forgot.emailPlaceholder")}
              value={email}
              onChangeText={setEmail}
              // Always Latin: keep the caret at the end in Arabic.
              ltr
              autoFocus
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              textContentType="emailAddress"
              returnKeyType="go"
              onSubmitEditing={() => void onSubmit()}
            />
          </View>
          {error ? <BoldError>{error}</BoldError> : null}
        </>
      )}
    </BoldScreen>
  );
}

const styles = StyleSheet.create({
  heading: { marginTop: 28 },
  sub: { marginTop: 8 },
  form: { marginTop: 36, marginBottom: 16 },
  successText: {
    ...RTL_TEXT,
    fontFamily: fonts.semibold,
    fontSize: 17,
    lineHeight: 28,
    color: colors.text,
    marginTop: 16,
  },
  // Its own LTR run so the address does not reorder inside Arabic.
  successEmail: { fontFamily: fonts.bold, color: colors.accent, writingDirection: "ltr" },
  note: { marginTop: 12 },
});
