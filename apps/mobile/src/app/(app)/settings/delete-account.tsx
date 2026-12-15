import { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMutation, useQuery } from "@tanstack/react-query";
import { WarningCircleIcon as WarningCircle } from "phosphor-react-native/src/icons/WarningCircle";

import { api } from "@/api/client";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { SettingsHeader } from "@/components/ui/SettingsHeader";
import { shortDate } from "@/lib/format";
import { useSession } from "@/stores/session";
import { colors, fonts, radius, spacing } from "@/theme/tokens";
import { RTL_TEXT } from "@/theme/rtl";
import { t } from "@/i18n";
import { showDialog } from "@/lib/dialog";

/**
 * Delete account — App Store 5.1.1(v) / Google Play account deletion.
 * Reachable from Settings (and from More for members without Settings), with
 * an "Are you sure?" confirmation before anything happens.
 *
 *   owner → POST /api/account/delete: the store and all its data are
 *           deleted after 30 days; cancellable until then (GET shows the date)
 *   staff → POST /api/account/delete-self: their login is deleted now; the
 *           store's data stays with the owner. Then signed out.
 */
export default function DeleteAccountScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const me = useSession((s) => s.me);
  const signOut = useSession((s) => s.signOut);
  const isOwner = me?.user.role === "owner";
  const [error, setError] = useState<string | null>(null);

  const status = useQuery({
    queryKey: ["account-deletion"],
    queryFn: () => api.request<{ scheduledAt: string | null }>("/api/account/delete"),
    enabled: isOwner,
  });
  const scheduledAt = status.data?.scheduledAt ?? null;

  const scheduleStore = useMutation({
    mutationFn: () =>
      api.request<{ scheduledAt?: string; deleted?: boolean }>("/api/account/delete", {
        method: "POST",
        // The confirm dialog is the confirmation; the API still checks the slug.
        body: { confirmSlug: me?.tenant.slug ?? "" },
      }),
    onSuccess: async (res) => {
      setError(null);
      if (!res?.deleted) {
        void status.refetch();
        return;
      }
      // The store is gone (immediate deletion): sign out and land on login.
      try {
        await signOut();
      } catch {
        useSession.setState({ status: "signedOut", me: null });
      }
      useSession.setState({ signInError: null });
      router.replace("/");
    },
    onError: () => setError(t("mobile.deleteAccount.errors.generic")),
  });

  const cancelStore = useMutation({
    mutationFn: () => api.request("/api/account/delete/cancel", { method: "POST" }),
    onSuccess: () => {
      setError(null);
      void status.refetch();
    },
    onError: () => setError(t("mobile.deleteAccount.errors.generic")),
  });

  const deleteSelf = useMutation({
    mutationFn: () => api.request("/api/account/delete-self", { method: "POST" }),
    onSuccess: async () => {
      try {
        await signOut();
      } catch {
        useSession.setState({ status: "signedOut", me: null });
      }
      router.replace("/");
    },
    onError: () => setError(t("mobile.deleteAccount.errors.generic")),
  });

  const confirm = () => {
    setError(null);
    showDialog(
      t("mobile.deleteAccount.confirmTitle"),
      isOwner ? t("mobile.deleteAccount.confirmOwner") : t("mobile.deleteAccount.confirmStaff"),
      [
        { text: t("mobile.deleteAccount.cancel"), style: "cancel" },
        {
          text: t("mobile.deleteAccount.confirmButton"),
          style: "destructive",
          onPress: () => (isOwner ? scheduleStore.mutate() : deleteSelf.mutate()),
        },
      ],
    );
  };

  const busy = scheduleStore.isPending || deleteSelf.isPending || cancelStore.isPending;
  const points = isOwner
    ? (["ownerStore", "ownerData", "ownerGrace"] as const)
    : (["staffLogin", "staffData"] as const);

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xxl }]}>
        <SettingsHeader
          parentLabel={t("app.settingsPage.title")}
          title={t("mobile.deleteAccount.title")}
          fallback="/settings"
          testID="delete-account-header"
        />

        <Card style={styles.card}>
          <View style={styles.iconWrap}>
            <WarningCircle size={28} color={colors.danger} weight="bold" />
          </View>
          <Text style={styles.lead}>
            {isOwner ? t("mobile.deleteAccount.leadOwner") : t("mobile.deleteAccount.leadStaff")}
          </Text>
          <View style={styles.list}>
            {points.map((k) => (
              <View key={k} style={styles.item}>
                <View style={styles.dot} />
                <Text style={styles.itemText}>{t(`mobile.deleteAccount.points.${k}`)}</Text>
              </View>
            ))}
          </View>

          {isOwner && scheduledAt ? (
            <View style={styles.scheduled} accessibilityLiveRegion="polite" testID="delete-account-scheduled">
              <Text style={styles.scheduledText}>
                {t("mobile.deleteAccount.scheduled", { date: shortDate(scheduledAt) })}
              </Text>
              <Button
                variant="outline"
                label={t("mobile.deleteAccount.cancelDeletion")}
                onPress={() => {
                  setError(null);
                  cancelStore.mutate();
                }}
                loading={cancelStore.isPending}
                testID="delete-account-cancel"
              />
            </View>
          ) : (
            <Button
              variant="outline"
              label={t("mobile.deleteAccount.button")}
              onPress={confirm}
              loading={busy}
              disabled={busy || (isOwner && status.isPending)}
              testID="delete-account-button"
            />
          )}

          {error ? (
            <Text style={styles.error} accessibilityLiveRegion="polite">
              {error}
            </Text>
          ) : null}
        </Card>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  content: { paddingHorizontal: spacing.lg, gap: spacing.lg },
  card: { gap: spacing.md },
  iconWrap: {
    width: 52,
    height: 52,
    borderRadius: radius.full,
    borderWidth: 1.5,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  lead: { ...RTL_TEXT, fontFamily: fonts.semibold, fontSize: 16, lineHeight: 26, color: colors.text },
  list: { gap: spacing.sm },
  item: { flexDirection: "row", gap: spacing.sm, alignItems: "flex-start" },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: colors.danger, marginTop: 9 },
  itemText: { ...RTL_TEXT, flex: 1, fontFamily: fonts.regular, fontSize: 15, lineHeight: 24, color: colors.textSecondary },
  scheduled: { gap: spacing.sm },
  scheduledText: { ...RTL_TEXT, fontFamily: fonts.semibold, fontSize: 14, lineHeight: 22, color: colors.danger },
  error: { ...RTL_TEXT, fontFamily: fonts.medium, fontSize: 13, color: colors.danger },
});
