import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { router } from "expo-router";

import {
  BoldBody,
  BoldButton,
  BoldError,
  BoldField,
  BoldHeading,
  BoldLink,
  BoldScreen,
  BoldTop,
} from "@/components/auth/Bold";
import { t } from "@/i18n";
import { useSession, type TwoFactorError } from "@/stores/session";
import { otpTyping } from "@/lib/field-rules";
import { normalizeDigits } from "@matgary/domain/collections/normalize";

/**
 * The second step of a sign-in for an account with 2FA on (doc 14 C7 /
 * decision D3-b). login.tsx pushes this the moment the session store holds a
 * `challenge` — the one-shot token POST /api/v1/auth/login answered with
 * instead of a session — and the store's verifyTwoFactor trades it plus the
 * code for the same session a plain sign-in gets.
 *
 * "Bold type" frame (components/auth/Bold.tsx): back arrow = "back to sign
 * in", big heading, one underline field, the verify button pinned below.
 *
 * Leaving is always through the store, never a bare router call: every
 * terminal outcome — expiry, the last attempt burnt, "back to sign in", and
 * a success — clears `challenge`, and the effect below is the ONE place that
 * turns "no challenge any more" into a pop. The login screen underneath then
 * shows the reason (session.signInError) in its own error box.
 */
const RECOVERY_RE = /^[0-9a-f]{5}-?[0-9a-f]{5}$/i;

function attemptsLeftLabel(n: number): string {
  if (n === 1) return t("mobile.twoFactor.attemptsLeft_one");
  if (n === 2) return t("mobile.twoFactor.attemptsLeft_two");
  return t("mobile.twoFactor.attemptsLeft_few", { n });
}

function errorLabel(error: TwoFactorError): string {
  if (error.code === "OTHER") return error.message;
  const count = error.attemptsLeft != null && error.attemptsLeft > 0 ? ` ${attemptsLeftLabel(error.attemptsLeft)}` : "";
  return `${t("mobile.twoFactor.invalidCode")}${count}`;
}

export default function TwoFactorScreen() {
  const challenge = useSession((s) => s.challenge);
  const status = useSession((s) => s.status);
  const signingIn = useSession((s) => s.signingIn);
  const error = useSession((s) => s.twoFactorError);
  const verifyTwoFactor = useSession((s) => s.verifyTwoFactor);
  const cancelTwoFactor = useSession((s) => s.cancelTwoFactor);

  const [code, setCode] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);

  // The challenge went away and we are not signed in: the store ended this
  // attempt (expired, out of tries, cancelled). On success the public stack
  // unmounts under the root guard and no navigation is wanted from here.
  useEffect(() => {
    if (challenge || status === "signedIn") return;
    if (router.canGoBack()) router.back();
    else router.replace("/login");
  }, [challenge, status]);

  const trimmed = code.trim();
  const canSubmit = useRecovery ? RECOVERY_RE.test(trimmed) : /^\d{6}$/.test(trimmed);

  const submit = () => {
    if (!canSubmit || signingIn) return;
    void verifyTwoFactor(trimmed);
  };

  const toggleMode = () => {
    setUseRecovery((v) => !v);
    setCode("");
  };

  return (
    <BoldScreen
      footer={
        // Button takes no testID; the wrapper is the automation handle.
        <View testID="two-factor-submit" collapsable={false}>
          <BoldButton
            label={t("mobile.twoFactor.verify")}
            loading={signingIn}
            disabled={!canSubmit}
            onPress={submit}
          />
        </View>
      }
    >
      <BoldTop onBack={signingIn ? undefined : cancelTwoFactor} testIDBack="two-factor-back" />

      <BoldHeading style={styles.heading}>{t("mobile.bold.twoFactor.title")}</BoldHeading>
      <View style={styles.sub}>
        <BoldBody>{t(useRecovery ? "mobile.twoFactor.recoveryHint" : "mobile.twoFactor.hint")}</BoldBody>
      </View>

      <View style={styles.form}>
        <BoldField
          // Remount on mode switch so the keyboard type actually changes
          // (a live TextInput keeps the keyboard it opened with) and
          // autoFocus fires again for the new field.
          key={useRecovery ? "recovery" : "totp"}
          label={t(useRecovery ? "mobile.twoFactor.recoveryLabel" : "mobile.twoFactor.codeLabel")}
          testID="two-factor-code"
          value={code}
          // TOTP: Arabic/Persian digits folded (never dropped); recovery codes
          // keep their letters, digits folded.
          onChangeText={(v) => setCode(useRecovery ? normalizeDigits(v) : otpTyping(v))}
          placeholder={useRecovery ? "ab12c-3d4e5" : "123456"}
          // Digits and hex only: keep the caret at the end in Arabic.
          ltr
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType={useRecovery ? "default" : "number-pad"}
          maxLength={useRecovery ? 11 : 8}
          textContentType="oneTimeCode"
          autoComplete="one-time-code"
          returnKeyType="go"
          onSubmitEditing={submit}
        />
      </View>

      <BoldLink
        testID="two-factor-recovery-toggle"
        disabled={signingIn}
        onPress={toggleMode}
        label={t(useRecovery ? "mobile.twoFactor.useAuthenticator" : "mobile.twoFactor.useRecovery")}
      />

      {error ? <BoldError testID="two-factor-error">{errorLabel(error)}</BoldError> : null}
    </BoldScreen>
  );
}

const styles = StyleSheet.create({
  heading: { marginTop: 28 },
  sub: { marginTop: 8 },
  form: { marginTop: 36, marginBottom: 8 },
});
