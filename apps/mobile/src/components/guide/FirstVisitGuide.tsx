import { useCallback, useEffect, useRef, useState } from "react";
import { Dimensions, Modal, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { router, useIsFocused } from "expo-router";

import { BoldHeading, NextArrow } from "@/components/auth/Bold";
import { getLocale, t, useLocale } from "@/i18n";
import { useSession } from "@/stores/session";
import {
  GUIDE_STEPS,
  hasSeenGuide,
  markGuideSeen,
  measureTarget,
  useGuide,
  type GuideKey,
  type Rect,
} from "@/stores/guide";
import { RTL_TEXT, directionStyle } from "@/theme/rtl";
import { MIN_TOUCH, colors, fonts, spacing } from "@/theme/tokens";

/**
 * The first-visit guide on Home (canvas "First-visit guide", Bold style).
 *
 * Welcome card → one popup per icon (bottom tabs, then the AI shortcut and
 * the bell) → "All set." The screen dims except a hole over the real icon,
 * ringed white + accent, with a thin line to the card. Every step can be
 * skipped; "Later" closes it without marking it seen, so it comes back on the
 * next visit to Home. Finishing or skipping marks it seen for this user.
 *
 * Mounted by the Home screen; More → "Replay the app guide" calls open().
 *
 * The overlay is a transparent full-screen Modal (its own native root) so it
 * also covers the bottom bar — hence the explicit direction style.
 */

const DIM = "rgba(18,18,24,0.64)";
const PAD = 6;
const GAP = 36;

export function FirstVisitGuide({ onStart }: { onStart?: () => void } = {}) {
  useLocale();
  const me = useSession((s) => s.me);
  const phase = useGuide((s) => s.phase);
  const setPhase = useGuide((s) => s.setPhase);
  const close = useGuide((s) => s.close);
  const userId = me?.user.id;

  // Auto-open once per user, after onboarding is done (the tour comes first).
  useEffect(() => {
    if (!userId || me?.onboardingComplete === false) return;
    if (!hasSeenGuide(userId) && useGuide.getState().phase === "idle") {
      // Let Home and the bottom bar lay out before measuring anything.
      const id = setTimeout(() => setPhase("intro"), 700);
      return () => clearTimeout(id);
    }
  }, [userId, me?.onboardingComplete, setPhase]);

  const toDone = useCallback(() => setPhase("done"), [setPhase]);

  const finish = useCallback(() => {
    if (userId) markGuideSeen(userId);
    close();
  }, [userId, close]);

  // Home stays mounted under other tabs; only draw the guide while Home is
  // the screen in front (More → "Replay" navigates here first).
  const focused = useIsFocused();
  if (phase === "idle" || !focused) return null;

  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent onRequestClose={finish}>
      <View style={[styles.fill, directionStyle(getLocale() === "ar")]}>
        {phase === "intro" ? (
          <CenterCard
            title={t("mobile.guide.intro.title")}
            body={t("mobile.guide.intro.body")}
            primary={t("mobile.guide.intro.show")}
            onPrimary={() => setPhase("steps")}
            secondary={t("mobile.guide.intro.later")}
            onSecondary={close}
          />
        ) : phase === "steps" ? (
          <Steps onSkip={finish} onDone={toDone} onStart={onStart} />
        ) : (
          <CenterCard
            title={t("mobile.guide.done.title")}
            body={t("mobile.guide.done.body")}
            primary={t("mobile.guide.done.cta")}
            onPrimary={() => {
              finish();
              router.navigate("/sales");
            }}
          />
        )}
      </View>
    </Modal>
  );
}

function Steps({ onSkip, onDone, onStart }: { onSkip: () => void; onDone: () => void; onStart?: () => void }) {
  const { width, height } = useWindowDimensions();
  /** The steps whose target is on screen, with their rects — measured once. */
  const [plan, setPlan] = useState<{ key: GuideKey; rect: Rect }[] | null>(null);
  const [index, setIndex] = useState(0);

  // Measure every target once when the steps start. onDone is read through a
  // ref so a parent re-render does not re-run (and re-dim) the measurement.
  const onDoneRef = useRef(onDone);
  useEffect(() => {
    onDoneRef.current = onDone;
  }, [onDone]);
  const onStartRef = useRef(onStart);
  useEffect(() => {
    let cancelled = false;
    // Bring Home back to the top first so the header icons are on screen,
    // then give the scroll a moment to settle before measuring.
    const start = onStartRef.current;
    start?.();
    const measureAll = () => Promise.all(GUIDE_STEPS.map(async (key) => ({ key, rect: await measureTarget(key) })));
    const timer = setTimeout(() => {
      void measureAll().then((all) => {
        if (cancelled) return;
        // Skip targets that are absent or scrolled off screen — a ring around
        // nothing is worse than one step fewer.
        const { height: winH } = Dimensions.get("window");
        const found = all.filter(
          (s): s is { key: GuideKey; rect: Rect } => s.rect !== null && s.rect.y >= 0 && s.rect.y + s.rect.h <= winH,
        );
        if (found.length === 0) onDoneRef.current();
        else setPlan(found);
      });
    }, start ? 150 : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, []);

  if (!plan) return <View style={[styles.fill, { backgroundColor: DIM }]} />;

  const step = plan[index];
  if (!step) return null;
  const total = plan.length;
  const last = index === total - 1;
  // Padded hole, kept on screen so the ring of an edge tab (More, Home)
  // does not run off the side.
  const EDGE = 5;
  const x0 = Math.max(EDGE, step.rect.x - PAD);
  const x1 = Math.min(width - EDGE, step.rect.x + step.rect.w + PAD);
  const r = {
    x: x0,
    y: step.rect.y - PAD,
    w: x1 - x0,
    h: step.rect.h + PAD * 2,
  };
  const cx = r.x + r.w / 2;
  const below = r.y + r.h / 2 < height / 2;

  // measureInWindow gives PHYSICAL coordinates, but under the Arabic root
  // direction Yoga treats left/right as start/end and mirrors them. So the
  // geometry layer is pinned LTR; only the card's content reads RTL.
  const rtl = getLocale() === "ar";
  return (
    <View style={[styles.fill, directionStyle(false)]}>
      {/* Four dim panes around the hole; the real icon shows through it. */}
      <View style={[styles.dim, { left: 0, right: 0, top: 0, height: Math.max(0, r.y) }]} />
      <View style={[styles.dim, { left: 0, right: 0, top: r.y + r.h, bottom: 0 }]} />
      <View style={[styles.dim, { left: 0, width: Math.max(0, r.x), top: r.y, height: r.h }]} />
      <View style={[styles.dim, { left: r.x + r.w, right: 0, top: r.y, height: r.h }]} />

      {/* Ring: white inner line, accent outer line. */}
      <View pointerEvents="none" style={[styles.ringOuter, { left: r.x - 3, top: r.y - 3, width: r.w + 6, height: r.h + 6 }]}>
        <View style={styles.ringInner} />
      </View>

      {/* Connector from the ring to the card. */}
      <View
        pointerEvents="none"
        style={[
          styles.line,
          below
            ? { left: cx, top: r.y + r.h + 3, height: GAP - 3 }
            : { left: cx, top: r.y - GAP, height: GAP - 3 },
        ]}
      />

      <View
        style={[
          styles.card,
          below ? { top: r.y + r.h + GAP } : { bottom: height - r.y + GAP },
          { maxWidth: width - spacing.lg * 2 },
          directionStyle(rtl),
        ]}
      >
        <View style={styles.cardTop}>
          <Text style={styles.counter}>
            {pad(index + 1)} / {pad(total)}
          </Text>
          {last ? null : (
            <Pressable onPress={onSkip} hitSlop={8} accessibilityRole="button" style={styles.skip}>
              <Text style={styles.skipText}>{t("mobile.guide.skip")}</Text>
            </Pressable>
          )}
        </View>
        <BoldHeading size={30}>{t(`mobile.guide.steps.${step.key}.title`)}</BoldHeading>
        <Text style={styles.body}>{t(`mobile.guide.steps.${step.key}.body`)}</Text>
        <View style={styles.cardBottom}>
          <View style={styles.dashes} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            {plan.map((s, i) => (
              <View
                key={s.key}
                style={[styles.dash, { width: i === index ? 20 : 7, backgroundColor: i <= index ? colors.accent : "#D6D1C7" }]}
              />
            ))}
          </View>
          <Pressable
            testID="guide-next"
            onPress={() => (last ? onDone() : setIndex(index + 1))}
            hitSlop={8}
            accessibilityRole="button"
            style={styles.next}
          >
            <Text style={styles.nextText}>{t(last ? "mobile.guide.finish" : "mobile.guide.next")}</Text>
            <NextArrow size={18} />
          </Pressable>
        </View>
      </View>
    </View>
  );
}

function CenterCard({
  title,
  body,
  primary,
  onPrimary,
  secondary,
  onSecondary,
}: {
  title: string;
  body: string;
  primary: string;
  onPrimary: () => void;
  secondary?: string;
  onSecondary?: () => void;
}) {
  return (
    <View style={[styles.fill, styles.center, { backgroundColor: DIM }]}>
      <View style={styles.centerCard}>
        <BoldHeading size={40}>{title}</BoldHeading>
        <Text style={styles.body}>{body}</Text>
        <Pressable testID="guide-primary" onPress={onPrimary} accessibilityRole="button" style={styles.primary}>
          <Text style={styles.primaryText}>{primary}</Text>
        </Pressable>
        {secondary && onSecondary ? (
          <Pressable testID="guide-later" onPress={onSecondary} accessibilityRole="button" style={styles.secondary}>
            <Text style={styles.secondaryText}>{secondary}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const pad = (n: number) => (n < 10 ? `0${n}` : String(n));

const styles = StyleSheet.create({
  fill: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
  dim: { position: "absolute", backgroundColor: DIM },
  ringOuter: { position: "absolute", borderRadius: 8, borderWidth: 2, borderColor: colors.accent, padding: 0 },
  ringInner: { flex: 1, borderRadius: 6, borderWidth: 2, borderColor: "#FFFFFF" },
  line: { position: "absolute", width: 1.5, backgroundColor: "#FFFFFF" },
  card: {
    position: "absolute",
    left: spacing.lg,
    right: spacing.lg,
    backgroundColor: "#FFFFFF",
    borderRadius: 6,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.lg + 2,
    gap: 6,
  },
  cardTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 28 },
  counter: { fontFamily: fonts.bold, fontSize: 13, color: colors.text, writingDirection: "ltr" },
  skip: { minHeight: 28, justifyContent: "center" },
  skipText: { fontFamily: fonts.bold, fontSize: 14, color: colors.textSecondary },
  body: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 14, lineHeight: 24, color: colors.textSecondary },
  cardBottom: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 6 },
  dashes: { flexDirection: "row", gap: 4 },
  dash: { height: 3 },
  next: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: MIN_TOUCH },
  nextText: { fontFamily: fonts.extrabold, fontSize: 16, color: colors.accent },
  center: { justifyContent: "center", paddingHorizontal: spacing.lg },
  centerCard: { backgroundColor: "#FFFFFF", borderRadius: 6, paddingHorizontal: 22, paddingVertical: 24, gap: 10 },
  primary: {
    height: 52,
    borderRadius: 6,
    backgroundColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 8,
  },
  primaryText: { fontFamily: fonts.bold, fontSize: 16, color: colors.onAccent },
  secondary: {
    height: 52,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: colors.text,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryText: { fontFamily: fonts.bold, fontSize: 16, color: colors.text },
});
