import { useEffect, useMemo, useState, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { router } from "expo-router";
import { getLocales } from "expo-localization";

import { ApiError, auth } from "@matgary/api-client";
import { dictionaries } from "@matgary/i18n";

import { getLocale, t } from "@/i18n";
import { api, deviceMeta } from "@/api/client";
import { getInstallId } from "@/auth/installId";
import { useGoBack } from "@/lib/nav";
import { handleFromStoreName, sanitizeHandleInput } from "@matgary/domain/store-handle/handle";
import { ARAB_COUNTRIES, findCountry } from "@matgary/domain/geo/arab-countries";
import { BoldSelect, FlagMark, PickerSheet } from "@/components/auth/BoldPicker";
import { useSession } from "@/stores/session";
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
import { RTL_TEXT } from "@/theme/rtl";
import { colors, fonts } from "@/theme/tokens";
import { AUTH } from "@/lib/field-rules";
import { useSingleFlight } from "@/hooks/useSingleFlight";
import { CheckIcon as Check } from "phosphor-react-native/src/icons/Check";
import { MapPinIcon as MapPin } from "phosphor-react-native/src/icons/MapPin";

/**
 * Sign up — "Bold type" direction (components/auth/Bold.tsx).
 *
 * The web's two-step wizard (account, then store) with a "01 / 02" counter,
 * one big question per step, and the primary action pinned to the bottom.
 * Validation, availability probes and the signup call are unchanged; field
 * copy still comes from `auth.signup.*` so the wording matches the web.
 * On success a new tenant goes to /onboarding (ready screen + tour).
 */
/**
 * The auth.signup subtree, read at render time so the language switch applies.
 * These strings byte-match the web's dictionary; a module-scope copy would
 * have frozen the locale at first load.
 */
const T = () => dictionaries[getLocale()].auth.signup;

/** The exact predicates the web form uses, so the two clients agree on "valid". */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const HANDLE_RE = /^[a-z0-9][a-z0-9-]*[a-z0-9]$/;

const isEmail = (v: string) => EMAIL_RE.test(v);
const isHandle = (v: string) => v.length >= 2 && v.length <= 40 && HANDLE_RE.test(v);

/** Suggest a store handle from the email's local part. Ported from the web. */
function suggestHandle(email: string): string {
  const local = email.split("@")[0] ?? "";
  const cleaned = local
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "")
    .replace(/^-+|-+$/g, "");
  return cleaned.length >= 2 ? cleaned : "";
}

/** The phone's region if it is an Arab country (else Egypt), and whether it came from the phone. */
function initialCountry(): { code: string; fromDevice: boolean } {
  const region = getLocales()[0]?.regionCode ?? null;
  const hit = findCountry(region);
  return hit ? { code: hit.code, fromDevice: true } : { code: "EG", fromDevice: false };
}

type Availability = "idle" | "checking" | "available" | "taken" | "invalid";

/**
 * Debounced availability probe.
 *
 * Both check routes are in middleware.ts PUBLIC_PATHS, so they answer without a
 * session — which is why these two are wireable natively when the signup
 * submit itself is not. They always return 200 `{ available, reason? }`: a
 * rate-limit deny is deliberately shaped like a syntax failure so the endpoint
 * cannot be used as a presence oracle. Advisory only; the server revalidates.
 */
function useAvailability(
  path: string,
  param: string,
  raw: string,
  valid: (v: string) => boolean,
): Availability {
  const [status, setStatus] = useState<Availability>("idle");

  useEffect(() => {
    const value = raw.trim().toLowerCase();
    if (!value) {
      setStatus("idle");
      return;
    }
    if (!valid(value)) {
      setStatus("invalid");
      return;
    }

    setStatus("checking");
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api
        .request<{ available: boolean; reason?: string }>(path, {
          query: { [param]: value },
          auth: false,
          noBranch: true,
          signal: controller.signal,
        })
        .then((json) => {
          setStatus(
            json.reason === "invalid"
              ? "invalid"
              : json.available
                ? "available"
                : "taken",
          );
        })
        .catch(() => {
          // The next keystroke aborted us, or the phone is offline. Neither is
          // worth a message — fall back to "we don't know" and let submit decide.
          setStatus("idle");
        });
    }, 350);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [path, param, raw, valid]);

  return status;
}

export default function SignupScreen() {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const locale = getLocale();
  const [initial] = useState(initialCountry);
  const [countryCode, setCountryCode] = useState(initial.code);
  const [countryTouched, setCountryTouched] = useState(false);
  const [divisionId, setDivisionId] = useState<string | null>(null);
  const [sheet, setSheet] = useState<"country" | "division" | null>(null);
  const country = findCountry(countryCode)!;
  const division = country.divisions.find((x) => x.id === divisionId);
  const name = (x: { ar: string; en: string }) => (locale === "ar" ? x.ar : x.en);
  const kind = (k: "label" | "pick" | "plural") => t(`mobile.bold.signup.kind.${country.kind}.${k}`);
  const countryItems = useMemo(
    () => ARAB_COUNTRIES.map((c) => ({ id: c.code, ar: c.ar, en: c.en, lead: <FlagMark code={c.code} /> })),
    [],
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [passwordConfirm, setPasswordConfirm] = useState("");
  const [storeName, setStoreName] = useState("");
  const [storeHandle, setStoreHandle] = useState("");
  const [handleEdited, setHandleEdited] = useState(false);
  // Raw Arabic being typed into the handle box — converted as a whole on each
  // keystroke ("كورنر" → corner, not k·o·r·n·r); the box shows the Latin
  // handle again on blur.
  const [handleDraft, setHandleDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);


  const emailStatus = useAvailability(
    "/api/account/email/check",
    "email",
    email,
    isEmail,
  );
  const handleStatus = useAvailability(
    "/api/account/store-handle/check",
    "handle",
    storeHandle,
    isHandle,
  );

  // The staff-login handle follows the store name (Arabic names are spelled
  // in Latin letters — lib/store-handle.ts) until the owner edits it; with no
  // usable store name yet, it falls back to the e-mail's local part.
  useEffect(() => {
    if (!handleEdited) setStoreHandle(handleFromStoreName(storeName) || suggestHandle(email));
  }, [email, storeName, handleEdited]);

  const goToStep2 = () => {
    setError(null);
    if (!isEmail(email.trim().toLowerCase())) {
      setError(T().errors.badEmail);
      return;
    }
    if (emailStatus === "taken") {
      setError(T().emailTaken);
      return;
    }
    if (password.length < 8) {
      setError(T().errors.shortPassword);
      return;
    }
    if (password !== passwordConfirm) {
      setError(T().errors.passwordMismatch);
      return;
    }
    setStep(2);
  };

  const [submitting, setSubmitting] = useState(false);

  const goToStep3 = () => {
    setError(null);
    if (!storeName.trim()) {
      setError(T().errors.storeNameRequired);
      return;
    }
    setStep(3);
  };

  const once = useSingleFlight();
  const submit = async () => {
    setError(null);
    if (!storeName.trim()) {
      setError(T().errors.storeNameRequired);
      setStep(2);
      return;
    }
    if (!division) return;
    setSubmitting(true);
    try {
      await auth.signup(api, {
        email: email.trim(),
        password,
        storeName: storeName.trim(),
        storeHandle: storeHandle.trim().toLowerCase(),
        country: country.code,
        region: division.id,
        platform: deviceMeta.platform,
        appVersion: deviceMeta.appVersion,
        installId: await getInstallId(),
      });
      // Signup returns the RAW permissions column; the session must be seeded
      // from /me, which is what adoptSession does.
      await useSession.getState().adoptSession();
      // Web sends brand-new tenants to /onboarding before the dashboard.
      router.replace("/onboarding");
    } catch (e) {
      setError(signupMessage(e));
    } finally {
      setSubmitting(false);
    }
  };

  const goToWelcome = useGoBack("/welcome");

  const back = () => {
    setError(null);
    if (step === 3) setStep(2);
    else if (step === 2) setStep(1);
    else goToWelcome();
  };

  const step1Disabled =
    !email.trim() ||
    password.length < 8 ||
    password !== passwordConfirm ||
    emailStatus === "checking" ||
    emailStatus === "taken" ||
    emailStatus === "invalid";

  const step2Disabled =
    !storeName.trim() ||
    !storeHandle.trim() ||
    handleStatus === "checking" ||
    handleStatus === "taken" ||
    handleStatus === "invalid";

  return (
    <BoldScreen
      footer={
        <>
          {step === 1 ? (
            <BoldButton testID="signup-next" label={T().next} onPress={goToStep2} disabled={step1Disabled} />
          ) : step === 2 ? (
            <BoldButton testID="signup-next-2" label={T().next} onPress={goToStep3} disabled={step2Disabled} />
          ) : (
            <BoldButton
              testID="signup-submit"
              label={T().submit}
              onPress={() => void once(submit)}
              loading={submitting}
              disabled={step2Disabled || !division}
            />
          )}
          <Text style={styles.footerLine}>
            {T().haveAccountQ}{" "}
            <Text style={styles.inlineLink} accessibilityRole="link" onPress={() => router.push("/login")}>
              {T().signIn}
            </Text>
          </Text>
        </>
      }
    >
      <BoldTop
        onBack={submitting ? undefined : back}
        testIDBack="signup-back"
        counter={t("mobile.bold.signup.counter", { n: step })}
      />

      <BoldHeading style={styles.heading}>
        {t(
          step === 1
            ? "mobile.bold.signup.step1Title"
            : step === 2
              ? "mobile.bold.signup.step2Title"
              : "mobile.bold.signup.step3Title",
        )}
      </BoldHeading>
      <View style={styles.sub}>
        <BoldBody>{step === 1 ? T().step1Sub : step === 2 ? T().step2Sub : t("mobile.bold.signup.step3Sub")}</BoldBody>
      </View>

      {step === 1 ? (
        <View style={[boldStyles.stack, styles.form]}>
          <BoldField
            label={T().emailLabel}
            testID="signup-email"
            maxLength={AUTH.EMAIL_MAX}
            placeholder={T().emailPlaceholder}
            value={email}
            onChangeText={setEmail}
            ltr
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
            textContentType="emailAddress"
            returnKeyType="next"
            hint={
              emailStatus === "available" ? (
                <BoldHint tone="ok">{T().emailAvailable}</BoldHint>
              ) : emailStatus === "taken" ? (
                <BoldHint tone="bad">{T().emailTaken}</BoldHint>
              ) : undefined
            }
          />
          <BoldField
            label={T().passwordLabel}
            testID="signup-password"
            maxLength={AUTH.PASSWORD_MAX}
            value={password}
            onChangeText={setPassword}
            secure
            autoCapitalize="none"
            textContentType="newPassword"
            returnKeyType="next"
            hint={
              <BoldHint tone={password.length >= 8 ? "ok" : "muted"}>
                {t("mobile.bold.signup.passwordRule")}
              </BoldHint>
            }
          />
          <BoldField
            label={T().passwordConfirmLabel}
            testID="signup-password-confirm"
            maxLength={AUTH.PASSWORD_MAX}
            value={passwordConfirm}
            onChangeText={setPasswordConfirm}
            secure
            autoCapitalize="none"
            textContentType="newPassword"
            returnKeyType="go"
            onSubmitEditing={goToStep2}
          />
        </View>
      ) : step === 2 ? (
        <View style={[boldStyles.stack, styles.form]}>
          <BoldField
            label={T().storeNameLabel}
            testID="signup-store-name"
            maxLength={AUTH.STORE_NAME_MAX}
            placeholder={T().storeNamePlaceholder}
            value={storeName}
            onChangeText={setStoreName}
            textContentType="organizationName"
            returnKeyType="next"
          />
          <BoldField
            label={T().handleLabel}
            testID="signup-store-handle"
            placeholder={T().handlePlaceholder}
            value={handleDraft ?? storeHandle}
            onBlur={() => setHandleDraft(null)}
            onChangeText={(value) => {
              // Arabic typed here is spelled in Latin letters instead of being
              // dropped by the [a-z0-9-] filter (@matgary/domain store-handle).
              setHandleDraft(/[\u0600-\u06FF]/.test(value) ? value : null);
              setStoreHandle(sanitizeHandleInput(value));
              setHandleEdited(true);
            }}
            // Latin once converted; a raw Arabic draft reads right-to-left.
            ltr={handleDraft === null}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={40}
            returnKeyType="next"
            onSubmitEditing={goToStep3}
            hint={
              <>
                <BoldHint>
                  {t("mobile.bold.signup.handleHint", {
                    example: `ahmed@${handleStatus === "invalid" || !storeHandle ? "yourstore" : storeHandle}`,
                  })}
                </BoldHint>
                {handleStatus === "available" ? <BoldHint tone="ok">{T().handleAvailable}</BoldHint> : null}
                {handleStatus === "taken" ? <BoldHint tone="bad">{T().handleTaken}</BoldHint> : null}
                {handleStatus === "invalid" && storeHandle.length >= 2 ? (
                  <BoldHint tone="bad">{T().handleInvalid}</BoldHint>
                ) : null}
              </>
            }
          />

        </View>
      ) : (
        <View style={[boldStyles.stack, styles.form]}>
          <BoldSelect
            testID="signup-country"
            label={t("mobile.bold.signup.countryLabel")}
            value={name(country)}
            placeholder={t("mobile.bold.signup.countrySheet")}
            lead={<FlagMark code={country.code} size={20} />}
            onPress={() => setSheet("country")}
            hint={
              initial.fromDevice && !countryTouched ? <BoldHint>{t("mobile.bold.signup.countryFromDevice")}</BoldHint> : undefined
            }
          />
          <BoldSelect
            testID="signup-division"
            label={kind("label")}
            value={division ? name(division) : undefined}
            placeholder={kind("pick")}
            icon={<MapPin size={22} color={colors.textSecondary} />}
            onPress={() => setSheet("division")}
          />
          {division && storeName.trim() ? (
            <View style={styles.summary}>
              <Check size={16} color={colors.successStrong} weight="bold" />
              <Text style={styles.summaryText} numberOfLines={1}>
                {`${storeName.trim()} · ${name(division)}${locale === "ar" ? "، " : ", "}${name(country)}`}
              </Text>
            </View>
          ) : null}

          {/* Consent — App Store 5.1.1 / Play User Data want the legal
              documents linked where the account is created. ONE dictionary
              template with {terms}/{privacy} so each locale keeps its own
              word order. */}
          <Text style={styles.consent} accessibilityRole="text">
            {renderTemplate(t("mobile.legal.consent"), {
              terms: (
                <Text
                  key="terms"
                  style={styles.inlineLink}
                  accessibilityRole="link"
                  onPress={() => router.push({ pathname: "/legal/terms", params: { from: "signup" } })}
                >
                  {t("mobile.legal.termsLabel")}
                </Text>
              ),
              privacy: (
                <Text
                  key="privacy"
                  style={styles.inlineLink}
                  accessibilityRole="link"
                  onPress={() => router.push({ pathname: "/legal/privacy", params: { from: "signup" } })}
                >
                  {t("mobile.legal.privacyLabel")}
                </Text>
              ),
            })}
          </Text>
        </View>
      )}

      <PickerSheet
        testID="sheet-country"
        visible={sheet === "country"}
        title={t("mobile.bold.signup.countrySheet")}
        note={t("mobile.bold.signup.countryNote", { n: ARAB_COUNTRIES.length })}
        items={countryItems}
        selectedId={country.code}
        onClose={() => setSheet(null)}
        onSelect={(code) => {
          if (code !== countryCode) setDivisionId(null);
          setCountryCode(code);
          setCountryTouched(true);
          setSheet(null);
        }}
      />
      <PickerSheet
        testID="sheet-division"
        visible={sheet === "division"}
        title={kind("pick")}
        note={`${t("mobile.bold.signup.divisionCount", {
          country: name(country),
          n: `${country.divisions.length} ${kind("plural")}`,
        })}`}
        items={country.divisions}
        selectedId={divisionId ?? undefined}
        onClose={() => setSheet(null)}
        onSelect={(id) => {
          setDivisionId(id);
          setSheet(null);
        }}
      />

      {error ? (
        <View style={styles.error}>
          <BoldError>{error}</BoldError>
        </View>
      ) : null}
    </BoldScreen>
  );
}

/**
 * Splits a dictionary template on its `{name}` placeholders and drops the
 * matching node in each slot, so a sentence can carry inline elements without
 * the code hard-wiring word order. Unknown placeholders echo back verbatim,
 * mirroring `interpolate()` in @matgary/i18n.
 */
function renderTemplate(template: string, slots: Record<string, ReactNode>): ReactNode[] {
  return template.split(/(\{\w+\})/).map((part, i) => {
    const m = /^\{(\w+)\}$/.exec(part);
    if (!m) return part;
    return m[1] in slots ? slots[m[1]] : <Text key={i}>{part}</Text>;
  });
}

/** Field codes from lib/auth/create-account.ts, in the shopkeeper's language. */
function signupMessage(e: unknown): string {
  if (!(e instanceof ApiError)) return t("mobile.signup.createFailed");
  switch (e.code) {
    case "EMAIL_TAKEN":
      return t("mobile.signup.emailTaken");
    case "HANDLE_TAKEN":
      return t("mobile.signup.handleTaken");
    case "BAD_EMAIL_FORMAT":
      return t("mobile.signup.badEmail");
    case "WEAK_PASSWORD":
      return t("auth.signup.errors.shortPassword");
    case "HANDLE_INVALID":
      return t("mobile.signup.handleRule");
    case "STORE_NAME_REQUIRED":
      return t("auth.signup.errors.storeNameRequired");
    case "LOCATION_INVALID":
      return t("mobile.bold.signup.locationInvalid");
  }
  switch (e.kind) {
    case "offline":
      return t("mobile.common.offline");
    case "rateLimited":
      return t("mobile.signup.tooMany");
    default:
      return t("mobile.signup.createFailed");
  }
}

const styles = StyleSheet.create({
  heading: { marginTop: 28 },
  sub: { marginTop: 8 },
  form: { marginTop: 32 },
  error: { marginTop: 20 },
  summary: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: -8 },
  summaryText: { ...RTL_TEXT, flexShrink: 1, fontFamily: fonts.bold, fontSize: 14, color: colors.successStrong },
  consent: {
    ...RTL_TEXT,
    fontFamily: fonts.regular,
    fontSize: 12,
    lineHeight: 20,
    color: colors.textSecondary,
  },
  inlineLink: { fontFamily: fonts.bold, color: colors.accent },
  footerLine: {
    fontFamily: fonts.regular,
    fontSize: 14,
    lineHeight: 22,
    color: colors.textSecondary,
    textAlign: "center",
    marginTop: 6,
  },
});
