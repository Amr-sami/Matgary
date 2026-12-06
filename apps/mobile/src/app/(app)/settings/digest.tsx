import { useEffect, useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ApiError } from "@matgary/api-client";
import { CaretDownIcon as CaretDown } from "phosphor-react-native/src/icons/CaretDown";
import { CheckCircleIcon as CheckCircle } from "phosphor-react-native/src/icons/CheckCircle";
import { MinusCircleIcon as MinusCircle } from "phosphor-react-native/src/icons/MinusCircle";

import { api } from "@/api/client";
import { Screen } from "@/components/layout/Screen";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Chip } from "@/components/ui/Chip";
import { Field } from "@/components/ui/Field";
import { SettingsHeader } from "@/components/ui/SettingsHeader";
import { ToggleRow } from "@/components/ui/ToggleRow";
import { useSession } from "@/stores/session";
import { RTL_TEXT } from "@/theme/rtl";
import { MIN_TOUCH, colors, fonts, radius, spacing } from "@/theme/tokens";
import { SkeletonFormField } from "@/components/ui/skeleton";
import { getLocale, t } from "@/i18n";
import { optionalEmailError } from "@/lib/text-rules";
import { useSingleFlight } from "@/hooks/useSingleFlight";

/**
 * PUT /api/digest/settings: ownerPhone ≤ 40, extras name 1–100, email().
 * Extra phone has no server max (inventory) — the client caps at 40 like
 * every other phone; phones stay free text (rule 13).
 */
const DIGEST = { PHONE_MAX: 40, NAME_MAX: 100, EMAIL_MAX: 200 } as const;

/**
 * Port of app__settings-digest.png.
 *
 * Two shapes had to change for a phone, both for the reason rule 5 exists:
 *
 *  - The hour is a 24-option <select> on the web. RN has no Select, and a
 *    24-row picker modal for one number is worse than the thing it replaces,
 *    so the field expands into a chip grid — the same control the filter rows
 *    already use.
 *  - "رقم الواتساب" sits beside its save button on the web, and the capture
 *    shows the result: "حفظ الرقم" broken one word per line. Stacked here.
 */
interface ExtraRecipient {
  name: string;
  phone?: string | null;
  email?: string | null;
  locale?: "ar" | "en" | null;
}

interface DigestSettings {
  enabled: boolean;
  digestHour: number;
  ownerPhone: string | null;
  sendOnEmpty: boolean;
  emailFallback: boolean;
  extraRecipients: ExtraRecipient[];
  managersSubscribed: string[];
}

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;

export default function DigestSettingsScreen() {
  const me = useSession((s) => s.me);

  const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(
    null,
  );
  const [phoneInput, setPhoneInput] = useState("");
  const [phoneDirty, setPhoneDirty] = useState(false);
  const [hoursOpen, setHoursOpen] = useState(false);
  const [extra, setExtra] = useState<ExtraRecipient>({ name: "", phone: "", email: "" });
  const extraEmailError = optionalEmailError(extra.email ?? "", t);
  const once = useSingleFlight();
  const [previewBranch, setPreviewBranch] = useState<string | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ["digest-settings"],
    queryFn: async () => {
      const res = await api.request<{ settings: DigestSettings }>(
        "/api/digest/settings",
      );
      return res.settings;
    },
  });

  const settings = q.data ?? null;

  // The phone input is uncontrolled by the server after first load — typing
  // must not be clobbered by a refetch, so it seeds once.
  useEffect(() => {
    if (settings && !phoneDirty) setPhoneInput(settings.ownerPhone ?? "");
  }, [settings, phoneDirty]);

  useEffect(() => {
    if (!previewBranch && me?.branch.id) setPreviewBranch(me.branch.id);
  }, [previewBranch, me?.branch.id]);

  const save = useMutation({
    mutationFn: async (patch: Partial<DigestSettings>) => {
      const res = await api.request<{ settings: DigestSettings }>(
        "/api/digest/settings",
        { method: "PATCH", body: patch },
      );
      return res.settings;
    },
    onSuccess: () => {
      setNotice({ tone: "ok", text: t("app.digestSettings.savedToast") });
      void q.refetch();
    },
    onError: () => setNotice({ tone: "err", text: t("app.digestSettings.errorToast") }),
  });

  const preview = useMutation({
    mutationFn: async (branchId: string) => {
      const res = await api.request<{ message: string }>("/api/digest/preview", {
        query: { branchId, locale: getLocale() },
      });
      return res.message;
    },
    onSuccess: (message) => setPreviewText(message),
    onError: () => setNotice({ tone: "err", text: t("app.digestSettings.previewErrorToast") }),
  });

  const forbidden = q.error instanceof ApiError && q.error.kind === "forbidden";

  return (
    <Screen onRefresh={() => void q.refetch()} refreshing={q.isRefetching}>
      <SettingsHeader
        parentLabel={t("app.settingsPage.title")}
        title={t("app.digestSettings.title")}
        subtitle={t("app.digestSettings.intro")}
      />

      {notice ? (
        <Pressable onPress={() => setNotice(null)}>
          <Text
            style={[
              styles.notice,
              notice.tone === "ok" ? styles.noticeOk : styles.noticeErr,
            ]}
          >
            {notice.text}
          </Text>
        </Pressable>
      ) : null}

      {forbidden ? (
        <Card>
          <Text style={styles.sectionHint}>
            {t("mobile.settings.digestPermission")}
          </Text>
        </Card>
      ) : !settings ? (
        <>
          <SkeletonFormField />
          <SkeletonFormField />
          <SkeletonFormField />
        </>
      ) : (
        <>
          {/* تفعيل الملخص */}
          <Card>
            <View style={styles.enableRow}>
              <View style={styles.enableBody}>
                <Text style={styles.sectionTitle}>{t("app.digestSettings.enable.title")}</Text>
                {/* Icon, not an emoji: the dictionary's ⚪/✅ have no glyph in
                    Cairo on iOS and render as a missing-character box. */}
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  {settings.enabled ? (
                    <CheckCircle size={16} color={colors.success} weight="fill" />
                  ) : (
                    <MinusCircle size={16} color={colors.textSecondary} />
                  )}
                  <Text style={styles.sectionHint}>
                    {settings.enabled
                      ? t("mobile.settings.digestActive", { time: `${String(settings.digestHour).padStart(2, "0")}:00` })
                      : t("mobile.settings.digestOff")}
                  </Text>
                </View>
              </View>
              <Button
                label={settings.enabled ? t("app.digestSettings.enable.disable") : t("app.digestSettings.enable.enable")}
                variant={settings.enabled ? "outline" : "primary"}
                onPress={() => save.mutate({ enabled: !settings.enabled })}
                loading={save.isPending}
                style={styles.smallButton}
              />
            </View>
          </Card>

          {/* رقم الواتساب الأساسي */}
          <Card title={t("app.digestSettings.phone.title")}>
            <Text style={styles.sectionHint}>
              {t("app.digestSettings.phone.intro")}
            </Text>
            <View style={styles.stack}>
              <Field
                label={t("app.digestSettings.phone.label")}
                value={phoneInput}
                onChangeText={(v) => {
                  setPhoneInput(v);
                  setPhoneDirty(true);
                }}
                placeholder={t("app.digestSettings.phone.placeholder")}
                keyboardType="phone-pad"
                textContentType="telephoneNumber"
                maxLength={DIGEST.PHONE_MAX}
                ltr
              />
              <Button
                label={t("app.digestSettings.phone.save")}
                variant="outline"
                disabled={!phoneDirty || save.isPending}
                onPress={() => {
                  save.mutate({ ownerPhone: phoneInput.trim() || null });
                  setPhoneDirty(false);
                }}
              />
            </View>
          </Card>

          {/* الميعاد */}
          <Card title={t("app.digestSettings.schedule.title")}>
            <Text style={styles.sectionHint}>
              {t("app.digestSettings.schedule.intro")}
            </Text>
            <Text style={styles.fieldLabel}>{t("app.digestSettings.schedule.hourLabel")}</Text>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: hoursOpen }}
              onPress={() => setHoursOpen((v) => !v)}
              style={styles.selectBox}
            >
              <Text numberOfLines={1} style={styles.selectValue}>
                {hh(settings.digestHour)}
              </Text>
              <CaretDown size={16} color={colors.textSecondary} />
            </Pressable>
            {hoursOpen ? (
              <View style={styles.hourGrid}>
                {HOURS.map((h) => (
                  <Chip
                    key={h}
                    label={hh(h)}
                    active={h === settings.digestHour}
                    onPress={() => {
                      setHoursOpen(false);
                      if (h !== settings.digestHour) save.mutate({ digestHour: h });
                    }}
                  />
                ))}
              </View>
            ) : null}
          </Card>

          {/* السلوك */}
          <Card title={t("app.digestSettings.behavior.title")}>
            <ToggleRow
              label={t("app.digestSettings.behavior.sendOnEmpty")}
              value={settings.sendOnEmpty}
              disabled={save.isPending}
              onValueChange={(v) => save.mutate({ sendOnEmpty: v })}
            />
            <ToggleRow
              label={t("app.digestSettings.behavior.emailFallback")}
              value={settings.emailFallback}
              disabled={save.isPending}
              onValueChange={(v) => save.mutate({ emailFallback: v })}
            />
          </Card>

          {/* مستقبلين إضافيين */}
          <Card title={t("app.digestSettings.extras.title")}>
            <Text style={styles.sectionHint}>
              {t("app.digestSettings.extras.intro")}
            </Text>
            {settings.extraRecipients.length === 0 ? (
              <Text style={styles.empty}>{t("app.digestSettings.extras.empty")}</Text>
            ) : (
              <View style={styles.recipients}>
                {settings.extraRecipients.map((r, i) => (
                  <View key={`${r.name}-${i}`} style={styles.recipientRow}>
                    <View style={styles.recipientBody}>
                      <Text numberOfLines={1} style={styles.recipientName}>
                        {r.name}
                      </Text>
                      <Text numberOfLines={1} style={styles.recipientMeta}>
                        {[r.phone, r.email].filter(Boolean).join(" · ") || "—"}
                      </Text>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t("app.digestSettings.extras.delete")}
                      disabled={save.isPending}
                      onPress={() =>
                        save.mutate({
                          extraRecipients: settings.extraRecipients.filter(
                            (_, idx) => idx !== i,
                          ),
                        })
                      }
                      style={styles.removeButton}
                    >
                      <Text style={styles.removeLabel}>{t("app.digestSettings.extras.delete")}</Text>
                    </Pressable>
                  </View>
                ))}
              </View>
            )}

            <View style={styles.stack}>
              <Field
                label={t("app.digestSettings.extras.nameLabel")}
                value={extra.name}
                onChangeText={(v) => setExtra({ ...extra, name: v })}
                maxLength={DIGEST.NAME_MAX}
              />
              <Field
                label={t("app.digestSettings.extras.phoneLabel")}
                value={extra.phone ?? ""}
                onChangeText={(v) => setExtra({ ...extra, phone: v })}
                keyboardType="phone-pad"
                textContentType="telephoneNumber"
                maxLength={DIGEST.PHONE_MAX}
                ltr
              />
              <Field
                label={t("app.digestSettings.extras.emailLabel")}
                value={extra.email ?? ""}
                onChangeText={(v) => setExtra({ ...extra, email: v })}
                keyboardType="email-address"
                textContentType="emailAddress"
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={DIGEST.EMAIL_MAX}
                ltr
                error={extraEmailError}
              />
              <Button
                label={t("app.digestSettings.extras.add")}
                variant="outline"
                disabled={!extra.name.trim() || extraEmailError !== null || save.isPending}
                onPress={() => {
                  void once(() => save.mutateAsync({
                    extraRecipients: [
                      ...settings.extraRecipients,
                      {
                        name: extra.name.trim(),
                        phone: extra.phone?.trim() || null,
                        email: extra.email?.trim() || null,
                      },
                    ],
                  }));
                  setExtra({ name: "", phone: "", email: "" });
                }}
              />
            </View>
          </Card>

          {/* معاينة */}
          <Card title={t("app.digestSettings.preview.title")}>
            <Text style={styles.sectionHint}>
              {t("app.digestSettings.preview.intro")}
            </Text>
            <View style={styles.branchChips}>
              {(me?.branches ?? []).map((b) => (
                <Chip
                  key={b.id}
                  label={b.name}
                  active={b.id === previewBranch}
                  onPress={() => setPreviewBranch(b.id)}
                />
              ))}
            </View>
            <Button
              label={t("app.digestSettings.preview.title")}
              variant="outline"
              disabled={!previewBranch || preview.isPending}
              loading={preview.isPending}
              onPress={() => previewBranch && preview.mutate(previewBranch)}
            />
            {previewText ? (
              <Text style={styles.previewBox}>{previewText}</Text>
            ) : null}
          </Card>
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  notice: {
    fontFamily: fonts.medium,
    fontSize: 13,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: radius.md,
    overflow: "hidden",
    ...RTL_TEXT,
  },
  noticeOk: { backgroundColor: colors.successLight, color: colors.successStrong },
  noticeErr: { backgroundColor: colors.dangerLight, color: colors.danger },

  enableRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.md,
  },
  enableBody: { flex: 1, minWidth: 0, gap: 4 },
  smallButton: {
    flexShrink: 0,
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing.lg,
  },

  sectionTitle: { fontFamily: fonts.semibold, fontSize: 16, color: colors.text, ...RTL_TEXT },
  sectionHint: {
    fontFamily: fonts.regular,
    fontSize: 12,
    color: colors.textSecondary,
    lineHeight: 20,
    ...RTL_TEXT,
  },
  stack: { gap: spacing.md, marginTop: spacing.lg },

  fieldLabel: {
    fontFamily: fonts.medium,
    fontSize: 14,
    color: colors.textSecondary,
    marginTop: spacing.lg,
    marginBottom: spacing.sm,
    ...RTL_TEXT,
  },
  selectBox: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
    minHeight: 52,
    paddingHorizontal: spacing.lg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    backgroundColor: colors.bg,
  },
  selectValue: {
    ...RTL_TEXT,
    fontFamily: fonts.regular,
    fontSize: 16,
    color: colors.text,
    fontVariant: ["tabular-nums"],
  },
  hourGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
    marginTop: spacing.md,
  },

  empty: {
    fontFamily: fonts.regular,
    fontSize: 13,
    color: colors.textSecondary,
    marginTop: spacing.md,
    ...RTL_TEXT,
  },
  recipients: { gap: spacing.sm, marginTop: spacing.md },
  recipientRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
  },
  recipientBody: { flex: 1, minWidth: 0 },
  recipientName: { fontFamily: fonts.medium, fontSize: 14, color: colors.text, ...RTL_TEXT },
  recipientMeta: {
    fontFamily: fonts.regular,
    fontSize: 12,
    color: colors.textSecondary,
    ...RTL_TEXT,
  },
  removeButton: {
    minHeight: MIN_TOUCH,
    justifyContent: "center",
    paddingHorizontal: spacing.sm,
    flexShrink: 0,
  },
  removeLabel: { ...RTL_TEXT, fontFamily: fonts.medium, fontSize: 13, color: colors.danger },

  branchChips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
    marginTop: spacing.lg,
    marginBottom: spacing.md,
  },
  previewBox: {
    marginTop: spacing.lg,
    padding: spacing.lg,
    borderRadius: radius.md,
    backgroundColor: colors.neutralTint,
    fontFamily: fonts.regular,
    fontSize: 13,
    lineHeight: 22,
    color: colors.neutralText,
    ...RTL_TEXT,
  },
});
