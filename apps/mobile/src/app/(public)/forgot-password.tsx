import { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { ApiError } from "@matgary/api-client";

import { t } from "@/i18n";
import { api } from "@/api/client";
import {
  BoldBody,
  BoldButton,
  BoldError,
  BoldField,
  BoldHeading,
  BoldHint,
  BoldLink,
  BoldScreen,
  BoldTop,
  boldStyles,
} from "@/components/auth/Bold";
import { OtpInput } from "@/components/auth/OtpInput";
import { RTL_TEXT } from "@/theme/rtl";
import { colors, fonts } from "@/theme/tokens";
import { AUTH } from "@/lib/field-rules";
import { normalizeDigitCode } from "@matgary/domain/validation/number-input";

/**
 * Forgot password, entirely in the app — "Bold type" frame
 * (components/auth/Bold.tsx):
 *
 *   1. email    POST /api/account/password/forgot-code  -> 6-digit code emailed
 *   2. code     POST /api/account/password/verify-code  -> one-time reset token
 *   3. password POST /api/account/password/reset        -> new password set,
 *               every other session signed out, "password changed" email sent
 *   4. done     back to sign in
 *
 * The server never says whether an email has an account (step 1 always
 * answers ok; a wrong code and an unknown email both answer invalid_code).
 * Codes expire after 10 minutes and die after 5 wrong tries
 * (apps/web/lib/repo/password-reset-code.ts).
 */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 8;
const RESEND_AFTER_SEC = 60;

type Step = "email" | "code" | "password" | "done";

export default function ForgotPasswordScreen() {
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [token, setToken] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [resendIn, setResendIn] = useState(0);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const cleanEmail = email.trim().toLowerCase();

  useEffect(() => () => {
    if (timer.current) clearInterval(timer.current);
  }, []);

  const startResendTimer = () => {
    setResendIn(RESEND_AFTER_SEC);
    if (timer.current) clearInterval(timer.current);
    timer.current = setInterval(() => {
      setResendIn((s) => {
        if (s <= 1 && timer.current) clearInterval(timer.current);
        return Math.max(0, s - 1);
      });
    }, 1000);
  };

  const goToLogin = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/login");
  };

  const onBack = () => {
    setError(null);
    setNotice(null);
    if (step === "code") setStep("email");
    else if (step === "password") setStep("code");
    else goToLogin();
  };

  // Step 1 (and "send a new code").
  const sendCode = async (resend = false) => {
    if (!EMAIL_RE.test(cleanEmail) || busy) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await api.request<{ ok: true }>("/api/account/password/forgot-code", {
        method: "POST",
        body: { email: cleanEmail },
        auth: false,
        noBranch: true,
      });
      setCode("");
      setStep("code");
      startResendTimer();
      if (resend) setNotice(t("mobile.bold.forgot.resent"));
    } catch {
      setError(t("auth.forgot.errors.generic"));
    } finally {
      setBusy(false);
    }
  };

  // Step 2.
  const verifyCode = async (entered?: string) => {
    const value = normalizeDigitCode(entered ?? code);
    if (value.length !== 6 || busy) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await api.request<{ ok: true; token: string }>("/api/account/password/verify-code", {
        method: "POST",
        body: { email: cleanEmail, code: value },
        auth: false,
        noBranch: true,
      });
      setToken(res.token);
      setStep("password");
    } catch (err) {
      const body = (err instanceof ApiError ? err.body : null) as { code?: string; attemptsLeft?: number } | null;
      if (body?.code === "too_many_attempts") {
        setError(t("mobile.bold.forgot.tooMany"));
        setResendIn(0);
      } else if (body?.code === "invalid_code" && typeof body.attemptsLeft === "number") {
        setError(t("mobile.bold.forgot.attemptsLeft", { n: String(body.attemptsLeft) }));
      } else if (body?.code === "invalid_code") {
        setError(t("mobile.bold.forgot.invalidCode"));
      } else {
        setError(t("auth.forgot.errors.generic"));
      }
      setCode("");
    } finally {
      setBusy(false);
    }
  };

  // Step 3.
  const savePassword = async () => {
    if (busy) return;
    if (password.length < MIN_PASSWORD) return setError(t("auth.reset.errors.short"));
    if (password !== confirm) return setError(t("auth.reset.errors.mismatch"));
    setError(null);
    setBusy(true);
    try {
      await api.request<{ ok: true }>("/api/account/password/reset", {
        method: "POST",
        body: { token, newPassword: password },
        auth: false,
        noBranch: true,
      });
      setPassword("");
      setConfirm("");
      setToken("");
      setStep("done");
    } catch (err) {
      // 400 here means the 15-minute token ran out (or was already used).
      if (err instanceof ApiError && err.status === 400) {
        setError(t("mobile.bold.forgot.codeExpired"));
        setToken("");
        setStep("email");
      } else {
        setError(t("auth.reset.errors.generic"));
      }
    } finally {
      setBusy(false);
    }
  };

  // The email sits in its own LTR run inside the Arabic sentence.
  const [subBefore, subAfter] = t("mobile.bold.forgot.codeSub").split("{email}");

  const view = (() => {
    if (step === "code") {
      const digits = normalizeDigitCode(code);
      return {
        title: t("mobile.bold.forgot.codeTitle"),
        footer: (
          <BoldButton
            testID="forgot-verify"
            label={t("mobile.bold.forgot.verify")}
            loading={busy}
            disabled={digits.length !== 6}
            onPress={() => void verifyCode()}
          />
        ),
        body: (
          <>
            <Text style={styles.subText}>
              {subBefore}
              <Text style={styles.email}>{cleanEmail}</Text>
              {subAfter ?? ""}
            </Text>
            <View style={styles.otp}>
              <OtpInput
                testID="forgot-code"
                accessibilityLabel={t("mobile.bold.forgot.codeLabel")}
                value={code}
                onChange={(v) => {
                  setCode(v);
                  if (error) setError(null);
                }}
                onComplete={(v) => void verifyCode(v)}
                error={Boolean(error)}
                disabled={busy}
              />
            </View>
            {error ? <BoldError testID="forgot-error">{error}</BoldError> : null}
            {notice ? <BoldHint tone="ok">{notice}</BoldHint> : null}
            <View style={styles.links}>
              {resendIn > 0 ? (
                <BoldHint>{t("mobile.bold.forgot.resendIn", { s: String(resendIn) })}</BoldHint>
              ) : (
                <BoldLink
                  testID="forgot-resend"
                  label={t("mobile.bold.forgot.resend")}
                  disabled={busy}
                  onPress={() => void sendCode(true)}
                />
              )}
              <BoldLink label={t("mobile.bold.forgot.changeEmail")} color={colors.textSecondary} onPress={onBack} />
            </View>
          </>
        ),
      };
    }
    if (step === "password") {
      return {
        title: t("mobile.bold.forgot.passwordTitle"),
        footer: (
          <BoldButton
            testID="forgot-save"
            label={t("auth.reset.submit")}
            loading={busy}
            disabled={password.length < MIN_PASSWORD || confirm.length === 0}
            onPress={() => void savePassword()}
          />
        ),
        body: (
          <>
            <View style={styles.sub}>
              <BoldBody>{t("auth.reset.subhead")}</BoldBody>
            </View>
            <View style={[boldStyles.stack, styles.form]}>
              <BoldField
                label={t("auth.reset.newPasswordLabel")}
                testID="forgot-password"
                maxLength={AUTH.PASSWORD_MAX}
                value={password}
                onChangeText={setPassword}
                secure
                autoFocus
                autoCapitalize="none"
                autoCorrect={false}
                textContentType="newPassword"
                returnKeyType="next"
                hint={
                  <BoldHint tone={password.length >= MIN_PASSWORD ? "ok" : "muted"}>
                    {t("mobile.bold.signup.passwordRule")}
                  </BoldHint>
                }
              />
              <BoldField
                label={t("auth.reset.confirmLabel")}
                testID="forgot-confirm"
                maxLength={AUTH.PASSWORD_MAX}
                value={confirm}
                onChangeText={setConfirm}
                secure
                autoCapitalize="none"
                autoCorrect={false}
                textContentType="newPassword"
                returnKeyType="go"
                onSubmitEditing={() => void savePassword()}
              />
            </View>
            {error ? <BoldError testID="forgot-error">{error}</BoldError> : null}
          </>
        ),
      };
    }
    if (step === "done") {
      return {
        title: t("auth.reset.successMsg"),
        footer: <BoldButton testID="forgot-to-login" label={t("auth.reset.continueToLogin")} onPress={goToLogin} />,
        body: (
          <View style={styles.sub} accessibilityLiveRegion="polite">
            <BoldBody>{t("auth.reset.successBody")}</BoldBody>
          </View>
        ),
      };
    }
    return {
      title: t("mobile.bold.forgot.title"),
      footer: (
        <BoldButton
          testID="forgot-submit"
          label={t("mobile.bold.forgot.sendCode")}
          loading={busy}
          disabled={!EMAIL_RE.test(cleanEmail)}
          onPress={() => void sendCode()}
        />
      ),
      body: (
        <>
          <View style={styles.sub}>
            <BoldBody>{t("mobile.bold.forgot.subhead")}</BoldBody>
          </View>
          <View style={styles.form}>
            <BoldField
              label={t("auth.forgot.emailLabel")}
              testID="forgot-email"
              maxLength={AUTH.EMAIL_MAX}
              placeholder={t("auth.forgot.emailPlaceholder")}
              value={email}
              onChangeText={setEmail}
              ltr
              autoFocus
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              textContentType="emailAddress"
              returnKeyType="go"
              onSubmitEditing={() => void sendCode()}
            />
          </View>
          {error ? <BoldError testID="forgot-error">{error}</BoldError> : null}
        </>
      ),
    };
  })();

  return (
    <BoldScreen footer={view.footer}>
      <BoldTop onBack={step === "done" ? goToLogin : onBack} testIDBack="forgot-back" />
      <BoldHeading style={styles.heading}>{view.title}</BoldHeading>
      {view.body}
    </BoldScreen>
  );
}

const styles = StyleSheet.create({
  heading: { marginTop: 28 },
  sub: { marginTop: 8 },
  form: { marginTop: 36, marginBottom: 16 },
  otp: { marginTop: 32, marginBottom: 16 },
  links: { marginTop: 20, gap: 14 },
  subText: {
    ...RTL_TEXT,
    fontFamily: fonts.regular,
    fontSize: 16,
    lineHeight: 26,
    color: colors.textSecondary,
    marginTop: 8,
  },
  // Its own LTR run so the address does not reorder inside Arabic.
  email: { fontFamily: fonts.bold, color: colors.text, writingDirection: "ltr" },
});
