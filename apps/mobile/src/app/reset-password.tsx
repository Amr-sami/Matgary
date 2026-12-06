import { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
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
  BoldScreen,
  BoldTop,
  boldStyles,
} from "@/components/auth/Bold";
import { colors } from "@/theme/tokens";
import { AUTH } from "@/lib/field-rules";

/**
 * Native port of apps/web/app/[lang]/(auth)/reset-password/page.tsx.
 *
 * Reachability: today this route is only reachable via the custom scheme
 * `matgary://reset-password?token=…` (scheme from app.config.ts), i.e. in dev
 * or when opened by hand. The reset email
 * (apps/web/app/api/account/password/forgot/route.ts) sends an https
 * `${origin}/${locale}/reset-password?token=…` link, and the app declares no
 * `ios.associatedDomains` / `android.intentFilters` and has no
 * `+native-intent.ts` to strip the `/ar|/en` prefix — so a tap on that email
 * lands on the web. Wiring universal links (AASA + assetlinks.json on the web
 * origin, app.config.ts entries, +native-intent redirect) is app-level work
 * tracked separately. Same "Bold type" frame as forgot-password.tsx
 * (components/auth/Bold.tsx): big heading per state, underline fields, the
 * action pinned below.
 *
 * Flow mirrors the web exactly:
 *   1. On mount, GET /api/account/password/reset/validate?token=… so a dead
 *      link is reported BEFORE the user types a password twice. A transport
 *      failure is treated as "valid" — the POST will surface the real error.
 *   2. POST /api/account/password/reset { token, newPassword }. The server's
 *      400/429 bodies carry a human `error` string, shown as-is (as the web
 *      does); anything else lands on the dictionary's generic error.
 *   3. Success card with a "Continue to sign in" button and a 5 s courtesy
 *      auto-redirect to /login.
 *
 * Every string is a t("auth.reset.*") call evaluated at render — nothing is
 * read at module scope, so the live language switch applies on remount.
 */
const AUTO_REDIRECT_MS = 5000;
const MIN_PASSWORD = 8;

type TokenState = "checking" | "valid" | "invalid";

export default function ResetPasswordScreen() {
  const params = useLocalSearchParams<{ token?: string | string[] }>();
  const rawToken = params.token;
  const token = (Array.isArray(rawToken) ? rawToken[0] : rawToken) ?? "";

  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tokenState, setTokenState] = useState<TokenState>(token ? "checking" : "invalid");

  const canSubmit = password.length >= MIN_PASSWORD && confirm.length > 0;

  const goToLogin = () => router.replace("/login");
  const goToForgot = () => router.replace("/forgot-password");

  // Pre-validate the token so a stale link surfaces immediately.
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    setTokenState("checking");
    api
      .request<{ valid: boolean }>(
        `/api/account/password/reset/validate?token=${encodeURIComponent(token)}`,
        { method: "GET", auth: false, noBranch: true },
      )
      .then((j) => {
        if (!cancelled) setTokenState(j.valid ? "valid" : "invalid");
      })
      .catch(() => {
        // Network blip → let the user try; the POST reports the real error.
        if (!cancelled) setTokenState("valid");
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  // Courtesy redirect AFTER the success card has rendered; the button is the
  // primary path and is always available.
  useEffect(() => {
    if (!done) return;
    const id = setTimeout(() => router.replace("/login"), AUTO_REDIRECT_MS);
    return () => clearTimeout(id);
  }, [done]);

  const onSubmit = async () => {
    if (busy) return;
    setError(null);
    if (password.length < MIN_PASSWORD) {
      setError(t("auth.reset.errors.short"));
      return;
    }
    if (password !== confirm) {
      setError(t("auth.reset.errors.mismatch"));
      return;
    }
    setBusy(true);
    try {
      // Public route (the user is not signed in) — no bearer, no branch header.
      await api.request<{ ok: true }>("/api/account/password/reset", {
        method: "POST",
        body: { token, newPassword: password },
        auth: false,
        noBranch: true,
      });
      setDone(true);
    } catch (e) {
      // 400 (bad/expired token, weak password) and 429 (rate-limited) carry a
      // human `error` string from the server — show it, like the web does.
      const serverMessage =
        e instanceof ApiError &&
        e.status !== null &&
        e.status < 500 &&
        e.message &&
        !e.message.startsWith("HTTP ")
          ? e.message
          : null;
      setError(serverMessage ?? t("auth.reset.errors.generic"));
    } finally {
      setBusy(false);
    }
  };

  // Each state picks its heading, body and pinned action; the frame is shared.
  const view = (() => {
    if (tokenState === "checking") {
      return {
        title: t("mobile.bold.reset.title"),
        body: (
          <View style={styles.checking} accessibilityLiveRegion="polite">
            <ActivityIndicator color={colors.accent} />
            <BoldBody>{t("auth.reset.checkingLink")}</BoldBody>
          </View>
        ),
        footer: null,
      };
    }
    if (tokenState === "invalid") {
      return {
        title: t("auth.reset.invalidTitle"),
        body: (
          <View style={styles.block} accessibilityLiveRegion="polite">
            <BoldError>{t("auth.reset.invalidLink")}</BoldError>
          </View>
        ),
        // The button names the ACTION the sentence above asks for.
        footer: <BoldButton label={t("auth.reset.requestNewLink")} onPress={goToForgot} />,
      };
    }
    if (done) {
      return {
        title: t("auth.reset.successMsg"),
        body: (
          <View style={styles.block} accessibilityLiveRegion="polite">
            <BoldBody>{t("auth.reset.successBody")}</BoldBody>
            <View style={{ height: 8 }} />
            <BoldBody>{t("auth.reset.redirecting")}</BoldBody>
          </View>
        ),
        footer: <BoldButton label={t("auth.reset.continueToLogin")} onPress={goToLogin} />,
      };
    }
    return {
      title: t("mobile.bold.reset.title"),
      body: (
        <>
          <View style={styles.sub}>
            <BoldBody>{t("auth.reset.subhead")}</BoldBody>
          </View>
          <View style={[boldStyles.stack, styles.form]}>
            <BoldField
              label={t("auth.reset.newPasswordLabel")}
              testID="reset-password"
              maxLength={AUTH.PASSWORD_MAX}
              value={password}
              onChangeText={setPassword}
              secure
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
              testID="reset-confirm"
              maxLength={AUTH.PASSWORD_MAX}
              value={confirm}
              onChangeText={setConfirm}
              secure
              autoCapitalize="none"
              autoCorrect={false}
              textContentType="newPassword"
              returnKeyType="go"
              onSubmitEditing={() => void onSubmit()}
            />
          </View>
          {error ? <BoldError>{error}</BoldError> : null}
        </>
      ),
      footer: (
        <BoldButton
          testID="reset-submit"
          label={t("auth.reset.submit")}
          loading={busy}
          disabled={!canSubmit}
          onPress={() => void onSubmit()}
        />
      ),
    };
  })();

  return (
    <BoldScreen footer={view.footer ?? undefined}>
      <BoldTop onBack={goToLogin} testIDBack="reset-back" />
      <BoldHeading style={styles.heading}>{view.title}</BoldHeading>
      {view.body}
    </BoldScreen>
  );
}

const styles = StyleSheet.create({
  heading: { marginTop: 28 },
  sub: { marginTop: 8 },
  form: { marginTop: 36, marginBottom: 16 },
  block: { marginTop: 16 },
  checking: { marginTop: 24, flexDirection: "row", alignItems: "center", gap: 12 },
});
