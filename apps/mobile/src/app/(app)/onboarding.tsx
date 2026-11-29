import { useState, type ReactNode } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { router, useIsFocused } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError, auth } from "@matgary/api-client";
import { dictionaries } from "@matgary/i18n";

import { getLocale, t, useLocale } from "@/i18n";
import { api } from "@/api/client";
import { useSession } from "@/stores/session";
import {
  BoldBody,
  BoldButton,
  BoldError,
  BoldHeading,
  BoldLink,
  BoldScreen,
  BoldTop,
  NextArrow,
  boldStyles,
} from "@/components/auth/Bold";
import { TourIllustration } from "@/components/onboarding/TourIllustrations";
import { RTL_TEXT, directionStyle } from "@/theme/rtl";
import { MIN_TOUCH, colors, fonts, spacing } from "@/theme/tokens";

/**
 * After sign-up: the "Ready." screen, then a 5-slide tour — "Bold type"
 * direction (components/auth/Bold.tsx).
 *
 * The ready screen keeps the one real decision of the web's onboarding — the
 * starting preset ("cornerstore" seeds the starter catalog, "blank" does not)
 * — and offers the tour or a straight skip. Skip, from the ready screen or
 * any slide, and Start on the last slide all submit the same call:
 * POST /api/v1/onboarding/complete (the bearer twin of the web's
 * completeOnboardingAction), then land on the dashboard.
 *
 * Also reachable from More → replay, where submitting again is harmless.
 *
 * The whole flow renders inside `Takeover`, a full-window Modal, so the tab
 * bar of the surrounding Tabs navigator never shows under it.
 */

type Preset = "cornerstore" | "blank";

/** The auth.onboarding subtree, read at render time so the language switch applies. */
const T = () => dictionaries[getLocale()].auth.onboarding;
const SLIDES = () => dictionaries[getLocale()].mobile.bold.tour.slides;

export default function OnboardingScreen() {
  useLocale();
  const me = useSession((s) => s.me);
  const refreshMe = useSession((s) => s.refreshMe);
  const qc = useQueryClient();

  const [preset, setPreset] = useState<Preset>("cornerstore");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  /** null = the ready screen; 0..4 = a tour slide. */
  const [slide, setSlide] = useState<number | null>(null);

  const dict = T();
  const shopName = me?.tenant.name ?? "";

  const submit = async () => {
    if (submitting) return;
    setError(null);
    if (!shopName.trim()) {
      setError(dict.errors.shopNameRequired);
      return;
    }
    setSubmitting(true);
    try {
      await auth.completeOnboarding(api, {
        preset,
        shopName: shopName.trim(),
        locale: getLocale(),
      });
      // The seed rewrote categories / brands / attributes and the shop name,
      // so every tenant-scoped read made before this is stale. Invalidate
      // everything; the session store keeps its own copy of /me.
      void qc.invalidateQueries();
      void refreshMe().catch(() => {});
      router.replace("/");
    } catch (e) {
      setError(errorCopy(e, dict.errors));
    } finally {
      setSubmitting(false);
    }
  };

  // Android back: one slide back; from the first slide, to the ready screen;
  // on the ready screen it stays put — this is a gate, as on the web.
  const onBack = slide === null ? () => {} : () => setSlide(slide === 0 ? null : slide - 1);

  return (
    <Takeover onBack={onBack}>
      {slide === null ? (
        <ReadyScreen
          shopName={shopName}
          preset={preset}
          onPreset={setPreset}
          onTour={() => setSlide(0)}
          onSkip={() => void submit()}
          submitting={submitting}
          error={error}
        />
      ) : (
        <TourSlide
          index={slide}
          shopName={shopName}
          onNext={() => (slide === SLIDES().length - 1 ? void submit() : setSlide(slide + 1))}
          onSkip={() => void submit()}
          submitting={submitting}
          error={error}
        />
      )}
    </Takeover>
  );
}

function ReadyScreen({
  shopName,
  preset,
  onPreset,
  onTour,
  onSkip,
  submitting,
  error,
}: {
  shopName: string;
  preset: Preset;
  onPreset: (p: Preset) => void;
  onTour: () => void;
  onSkip: () => void;
  submitting: boolean;
  error: string | null;
}) {
  const dict = T();
  return (
    <BoldScreen
      footer={
        <View style={boldStyles.actions}>
          <BoldButton testID="onboarding-start-tour" label={t("mobile.bold.ready.startTour")} onPress={onTour} disabled={submitting} />
          <BoldButton
            testID="onboarding-skip"
            label={t("mobile.bold.ready.skip")}
            variant="outline"
            onPress={onSkip}
            loading={submitting}
          />
        </View>
      }
    >
      <BoldTop />
      <View style={styles.readyMiddle}>
        {shopName ? <Text style={styles.storeLine}>✓  {shopName}</Text> : null}
        <BoldHeading size={76}>{t("mobile.bold.ready.title")}</BoldHeading>
        <View style={{ height: spacing.md }} />
        <BoldBody>{t("mobile.bold.ready.body")}</BoldBody>
      </View>

      <Text style={styles.presetTitle}>{t("mobile.bold.ready.presetTitle")}</Text>
      <View style={styles.presets}>
        <PresetOption
          selected={preset === "cornerstore"}
          title={dict.step1.cornerstoreTitle}
          body={dict.step1.cornerstoreBody}
          onPress={() => onPreset("cornerstore")}
        />
        <PresetOption
          selected={preset === "blank"}
          title={dict.step1.blankTitle}
          body={dict.step1.blankBody}
          onPress={() => onPreset("blank")}
        />
      </View>
      {error ? (
        <View style={{ marginTop: spacing.lg }}>
          <BoldError>{error}</BoldError>
        </View>
      ) : null}
    </BoldScreen>
  );
}

/** Outline-only choice: a ring that fills with a dot, no tinted row. */
function PresetOption({
  selected,
  title,
  body,
  onPress,
}: {
  selected: boolean;
  title: string;
  body: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ selected }}
      style={[styles.option, selected && styles.optionOn]}
    >
      <View style={[styles.radio, selected && styles.radioOn]}>{selected ? <View style={styles.radioDot} /> : null}</View>
      <View style={styles.flex}>
        <Text style={styles.optionTitle}>{title}</Text>
        <Text style={styles.optionBody}>{body}</Text>
      </View>
    </Pressable>
  );
}

function TourSlide({
  index,
  shopName,
  onNext,
  onSkip,
  submitting,
  error,
}: {
  index: number;
  shopName: string;
  onNext: () => void;
  onSkip: () => void;
  submitting: boolean;
  error: string | null;
}) {
  const insets = useSafeAreaInsets();
  const slides = SLIDES();
  const total = slides.length;
  const last = index === total - 1;
  const current = slides[index];

  return (
    <View style={[styles.tourRoot, { paddingTop: insets.top + spacing.sm }]}>
      <BoldTop
        counter={t("mobile.bold.tour.counter", { n: index + 1, total })}
        end={
          last ? (
            <View />
          ) : (
            <BoldLink testID="tour-skip" label={t("mobile.bold.tour.skip")} color={colors.text} onPress={onSkip} disabled={submitting} />
          )
        }
      />

      <BoldHeading size={44} style={styles.tourHeading}>
        {current?.title}
      </BoldHeading>
      <View style={styles.tourBody}>
        <BoldBody>{current?.body}</BoldBody>
      </View>

      <View style={styles.tourNav}>
        <View style={styles.dashes} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {slides.map((_, i) => (
            <View
              key={i}
              style={[
                styles.dash,
                { width: i === index ? 22 : 8, backgroundColor: i <= index ? colors.accent : "#D6D1C7" },
              ]}
            />
          ))}
        </View>
        <Pressable
          testID="tour-next"
          onPress={onNext}
          disabled={submitting}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityState={{ busy: submitting }}
          style={styles.next}
        >
          <Text style={styles.nextText}>{t(last ? "mobile.bold.tour.done" : "mobile.bold.tour.next")}</Text>
          <NextArrow />
        </Pressable>
      </View>
      {error ? <BoldError>{error}</BoldError> : null}

      <View style={styles.illustration}>
        <TourIllustration index={index} storeName={shopName} />
      </View>
    </View>
  );
}

/**
 * The route answers with the web action's codes; same copy, same table. But
 * the transport speaks first: http.ts throws `offline` / `timeout` with no
 * code at all, and 403 / 429 carry codes the table does not know, so those
 * kinds get the shared mobile.common copy (same as returns.tsx / tasks.tsx)
 * instead of collapsing to "something went wrong".
 */
function errorCopy(
  e: unknown,
  errors: ReturnType<typeof T>["errors"],
): string {
  if (!(e instanceof ApiError)) return errors.internal;
  if (e.status === 401) return errors.unauthorized;
  switch (e.kind) {
    case "offline":
      return t("mobile.common.offline");
    case "timeout":
      return t("mobile.common.timeout");
    case "forbidden":
      return t("mobile.common.forbidden");
    case "rateLimited":
      return t("mobile.common.tooManyAttempts");
    default:
      break;
  }
  switch (e.code) {
    case "SHOP_NAME_REQUIRED":
      return errors.shopNameRequired;
    case "INVALID_PHONE":
      return errors.invalidPhone;
    case "INVALID_INPUT":
      return errors.invalidInput;
    case "PRIMARY_BRANCH_MISSING":
      return errors.primaryBranchMissing;
    default:
      return errors.internal;
  }
}

/**
 * Full-window host for the wizard.
 *
 * `(app)` is a Tabs navigator whose custom BottomNav draws the same seven tabs
 * under every route — it reads no `tabBarStyle`, so `display: "none"` would
 * change nothing. Left as a plain tab scene the wizard sits above a bar with
 * nothing highlighted and one tap from abandoning setup. A full-screen Modal
 * is the screen-local way to own the window: it covers the bar, and it is
 * gated on focus so it drops the moment a step-2 tip pushes another tab (tab
 * scenes stay mounted). A Modal is its own native root, hence the nested
 * SafeAreaProvider and the explicit direction.
 */
function Takeover({ onBack, children }: { onBack: () => void; children: ReactNode }) {
  const focused = useIsFocused();
  return (
    <>
      {/* Fills the tab scene so the frame before the Modal presents is not white. */}
      <View style={styles.root} />
      <Modal
        visible={focused}
        animationType="none"
        presentationStyle="fullScreen"
        statusBarTranslucent
        navigationBarTranslucent
        onRequestClose={onBack}
      >
        <SafeAreaProvider>
          <View style={[styles.flex, directionStyle(getLocale() === "ar")]}>{children}</View>
        </SafeAreaProvider>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  readyMiddle: { paddingTop: 36, paddingBottom: 28 },
  storeLine: { ...RTL_TEXT, fontFamily: fonts.bold, fontSize: 15, color: colors.successStrong, marginBottom: 4 },
  presetTitle: { ...RTL_TEXT, fontFamily: fonts.bold, fontSize: 13, color: colors.textSecondary, marginBottom: spacing.sm },
  presets: { gap: spacing.sm },
  option: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 6,
    padding: spacing.md,
    minHeight: MIN_TOUCH,
  },
  optionOn: { borderColor: colors.text },
  radio: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: "#B0AAA0",
    alignItems: "center",
    justifyContent: "center",
    marginTop: 3,
  },
  radioOn: { borderColor: colors.accent },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.accent },
  optionTitle: { ...RTL_TEXT, fontFamily: fonts.bold, fontSize: 15, color: colors.text },
  optionBody: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 13, lineHeight: 20, color: colors.textSecondary },
  tourRoot: { flex: 1, backgroundColor: colors.bg, paddingHorizontal: spacing.xxl },
  tourHeading: { marginTop: 22 },
  tourBody: { marginTop: 10 },
  tourNav: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 18, minHeight: MIN_TOUCH },
  dashes: { flexDirection: "row", gap: 4 },
  dash: { height: 3 },
  next: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: MIN_TOUCH },
  nextText: { fontFamily: fonts.extrabold, fontSize: 17, color: colors.accent },
  illustration: { flex: 1, marginTop: 18, minHeight: 280 },
});
