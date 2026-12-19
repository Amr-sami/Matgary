import { useEffect, useState } from "react";
import { Modal, View } from "react-native";
import * as Location from "expo-location";
import * as Notifications from "expo-notifications";

import { PopupCard } from "@/components/ui/AppPopup";
import { t, useLocale } from "@/i18n";
import { hasAskedPermissions, markPermissionsAsked } from "@/stores/guide";
import { usePush } from "@/stores/push";
import { useSession } from "@/stores/session";
import { directionStyle } from "@/theme/rtl";

/**
 * One-time permissions ask on first open (owner request 2026-12-19): staff
 * only found the notification switch by digging into Settings. Before the
 * first-visit guide, one card explains what Storo needs — notifications
 * (sales, check-ins, alerts) and location (store check-in) — and one tap
 * raises both OS dialogs in turn. Skipped entirely when both are already
 * granted; shown once per user on this device whatever they answer.
 */
export function PermissionsPrompt({ onDone }: { onDone: () => void }) {
  const locale = useLocale((s) => s.locale);
  const userId = useSession((s) => s.me?.user.id);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!userId) return;
    if (hasAskedPermissions(userId)) {
      onDone();
      return;
    }
    let cancelled = false;
    void (async () => {
      const [n, l] = await Promise.all([
        Notifications.getPermissionsAsync().catch(() => null),
        Location.getForegroundPermissionsAsync().catch(() => null),
      ]);
      if (cancelled) return;
      if (n?.granted && l?.granted) {
        markPermissionsAsked(userId);
        onDone();
        return;
      }
      setVisible(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, onDone]);

  const finish = () => {
    if (userId) markPermissionsAsked(userId);
    setVisible(false);
    onDone();
  };

  const allow = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const n = await Notifications.getPermissionsAsync();
      if (!n.granted && n.canAskAgain) await Notifications.requestPermissionsAsync();
      const l = await Location.getForegroundPermissionsAsync();
      if (!l.granted && l.canAskAgain) await Location.requestForegroundPermissionsAsync();
      // Register (or re-register) this phone for pushes with the new answer.
      usePush.getState().retry();
    } catch {
      // An OS dialog failing must not trap the user on this card.
    } finally {
      setBusy(false);
      finish();
    }
  };

  if (!visible) return null;
  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent onRequestClose={finish}>
      <PopupCardWrap rtl={locale === "ar"}>
        <PopupCard
          title={t("mobile.permissions.title")}
          body={t("mobile.permissions.body")}
          primary={t("mobile.permissions.allow")}
          onPrimary={() => void allow()}
          secondary={t("mobile.permissions.later")}
          onSecondary={finish}
          testID="permissions-prompt"
        />
      </PopupCardWrap>
    </Modal>
  );
}

function PopupCardWrap({ rtl, children }: { rtl: boolean; children: React.ReactNode }) {
  return <View style={[{ flex: 1 }, directionStyle(rtl)]}>{children}</View>;
}
