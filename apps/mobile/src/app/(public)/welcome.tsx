import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { router, useIsFocused } from "expo-router";
import { StatusBar } from "expo-status-bar";

import {
  BoldBody,
  BoldButton,
  BoldHeading,
  BoldLink,
  BoldLogo,
  BoldScreen,
  boldStyles,
} from "@/components/auth/Bold";
import { LanguagePill } from "@/components/ui/LanguagePill";
import { t } from "@/i18n";
import { useSession } from "@/stores/session";
import { fonts, spacing } from "@/theme/tokens";

/**
 * The first screen a signed-out user sees (anchor of the public stack).
 *
 * Bold direction: one full-blue surface, the real wordmark recoloured white,
 * a three-word headline, and the two ways in. The language pill sits on the
 * blue too, so a shopkeeper can switch before reading anything else.
 */
/** Module scope: survives remounts, reset by a reload. */
let devHopDone = false;

export default function WelcomeScreen() {
  const startDemo = useSession((s) => s.startDemo);
  const signingIn = useSession((s) => s.signingIn);
  // Only the demo button's own failure belongs here — not a stale sign-in
  // error left in the store by the login screen.
  const [demoError, setDemoError] = useState<string | null>(null);
  const onDemo = async () => {
    setDemoError(null);
    await startDemo();
    setDemoError(useSession.getState().signInError);
  };
  // White status-bar glyphs on the blue, only while this screen is in front.
  const focused = useIsFocused();

  // Dev auto-login lives on the login screen; hop there once per launch so
  // the daily loop (and CI) still lands signed in. Once, like login's own
  // guard: after a sign-out the welcome screen must stay put. Dead code in
  // release builds.
  useEffect(() => {
    if (__DEV__ && process.env.EXPO_PUBLIC_DEV_AUTOLOGIN === "1" && !devHopDone) {
      devHopDone = true;
      router.push("/login");
    }
  }, []);

  return (
    <BoldScreen
      tone="accent"
      footer={
        <View style={boldStyles.actions}>
          <BoldButton
            testID="welcome-create"
            label={t("mobile.bold.welcome.create")}
            variant="white"
            onPress={() => router.push("/signup")}
          />
          <BoldButton
            testID="welcome-sign-in"
            label={t("mobile.bold.welcome.signIn")}
            variant="outlineWhite"
            onPress={() => router.push("/login")}
          />
          <BoldLink
            center
            label={signingIn ? t("auth.demo.busy") : t("mobile.bold.welcome.demo")}
            color="rgba(255,255,255,0.85)"
            disabled={signingIn}
            onPress={() => void onDemo()}
          />
        </View>
      }
    >
      {focused ? <StatusBar style="light" /> : null}
      <View style={styles.top}>
        <BoldLogo tone="white" height={36} />
        <LanguagePill onDark style={styles.pill} />
      </View>

      <View style={styles.middle}>
        <BoldHeading size={76} color="#FFFFFF">
          {t("mobile.bold.welcome.headline")}
        </BoldHeading>
        <View style={{ height: spacing.xl }} />
        <BoldBody color="rgba(255,255,255,0.85)">{t("mobile.bold.welcome.body")}</BoldBody>
        {demoError ? <Text style={styles.error}>{demoError}</Text> : null}
      </View>
    </BoldScreen>
  );
}

const styles = StyleSheet.create({
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 44 },
  // A thin frame so the pill reads as a control on the blue.
  pill: { borderWidth: 1, borderColor: "rgba(255,255,255,0.5)" },
  middle: { flex: 1, justifyContent: "center", paddingVertical: spacing.xxl },
  error: {
    fontFamily: fonts.semibold,
    fontSize: 14,
    color: "#FFFFFF",
    marginTop: spacing.lg,
    textAlign: "left",
  },
});
