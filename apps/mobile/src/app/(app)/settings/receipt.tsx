import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, settings } from "@matgary/api-client";
import { ArrowCounterClockwiseIcon as ArrowCounterClockwise } from "phosphor-react-native/src/icons/ArrowCounterClockwise";
import { CameraIcon as Camera } from "phosphor-react-native/src/icons/Camera";
import { CaretDownIcon as CaretDown } from "phosphor-react-native/src/icons/CaretDown";
import { CaretUpIcon as CaretUp } from "phosphor-react-native/src/icons/CaretUp";
import { TextAlignLeftIcon as TextAlignLeft } from "phosphor-react-native/src/icons/TextAlignLeft";
import { TextAlignCenterIcon as TextAlignCenter } from "phosphor-react-native/src/icons/TextAlignCenter";
import { TextAlignRightIcon as TextAlignRight } from "phosphor-react-native/src/icons/TextAlignRight";
import { EyeIcon as Eye } from "phosphor-react-native/src/icons/Eye";
import { EyeSlashIcon as EyeSlash } from "phosphor-react-native/src/icons/EyeSlash";
import { PencilSimpleIcon as PencilSimple } from "phosphor-react-native/src/icons/PencilSimple";
import { PlusIcon as Plus } from "phosphor-react-native/src/icons/Plus";
import { TrashIcon as Trash } from "phosphor-react-native/src/icons/Trash";

import { api } from "@/api/client";
import { Screen } from "@/components/layout/Screen";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Chip } from "@/components/ui/Chip";
import { Field } from "@/components/ui/Field";
import { Segmented } from "@/components/ui/Segmented";
import { SettingsHeader } from "@/components/ui/SettingsHeader";
import { ToggleRow } from "@/components/ui/ToggleRow";
import { receiptDate, receiptMoney } from "@/receipt/html";
import { useLogoPicker } from "@/lib/useLogoPicker";
import { useSession } from "@/stores/session";
import { RTL_TEXT, directionStyle } from "@/theme/rtl";
import { MIN_TOUCH, colors, fonts, radius, spacing } from "@/theme/tokens";
import { SkeletonFormField } from "@/components/ui/skeleton";
import { t } from "@/i18n";

/**
 * Receipt designer — the web's ReceiptCustomisationCard + ReceiptDesigner
 * (apps/web/components/settings/) as one native screen (doc 02 §2.13).
 *
 * Shape changes for a phone:
 *  - `@dnd-kit` drag-to-reorder becomes up/down arrows per section. No
 *    draggable list is installed and the spec allows the swap; seven rows
 *    don't need a drag handle anyway.
 *  - The custom-text editor is inline under its row instead of a popover.
 *  - The logo is read-only here (no image picker) — changing it is web-only.
 *  - The font trio (Cairo / Tajawal / Lemonada) is only loaded on the web,
 *    so the preview renders in the app font and says so.
 *
 * Owner-only — deliberately STRICTER than the web. The web page is reached
 * via the `view_settings` permission and does not `isOwner`-gate the receipt
 * section; PATCH /api/settings only runs requireTenantWithBranch (no
 * permission check), so until the server enforces one (spec §2.13, still
 * open) the mobile Settings index marks this tile ownerOnly and the screen
 * re-checks it here.
 */
type ShopSettings = settings.ShopSettings;
type ReceiptBlockKey = settings.ReceiptBlockKey;
type ReceiptFixedBlock = settings.ReceiptFixedBlock;
type ReceiptCustomBlock = settings.ReceiptCustomBlock;
// The Receipt Settings screen is the ONE place to configure what prints on
// the receipt — including the phone number. `shopPhone` belongs to the
// Store-info surface in the schema but editing it from here saves the Owner
// a round-trip to a second settings page. The write still goes through the
// same PATCH /api/settings column.
type Draft = Pick<
  ShopSettings,
  (typeof settings.RECEIPT_SETTINGS_FIELDS)[number] | "shopPhone"
>;
type Align = "left" | "center" | "right";

const pickDraft = (s: ShopSettings): Draft => ({
  receiptLogoSize: s.receiptLogoSize,
  receiptFooterText: s.receiptFooterText,
  receiptLanguage: s.receiptLanguage,
  receiptShowLoyalty: s.receiptShowLoyalty,
  receiptFontFamily: s.receiptFontFamily,
  receiptBlockOrder: [...s.receiptBlockOrder],
  receiptCustomBlocks: Object.fromEntries(
    Object.entries(s.receiptCustomBlocks).map(([id, b]) => [id, { ...b }]),
  ),
  receiptTaxRegistration: s.receiptTaxRegistration,
  receiptTaxCardNumber: s.receiptTaxCardNumber,
  receiptSlogan: s.receiptSlogan,
  receiptReturnPolicy: s.receiptReturnPolicy,
  receiptAddress: s.receiptAddress,
  receiptReferencePrefix: s.receiptReferencePrefix,
  receiptShowAddress: s.receiptShowAddress,
  receiptShowSlogan: s.receiptShowSlogan,
  receiptShowTaxInfo: s.receiptShowTaxInfo,
  receiptShowReturnPolicy: s.receiptShowReturnPolicy,
  receiptBlockAlignments: { ...s.receiptBlockAlignments },
  shopPhone: s.shopPhone,
});

/** Thin helpers over the (intentionally sparse) alignment map — centre
 *  entries are dropped by the server normaliser, so missing keys mean
 *  centre. These wrappers keep the JSX tight. */
const alignOf = (
  map: Record<string, Align> | undefined,
  key: string,
): Align => {
  const v = map?.[key];
  return v === "left" || v === "right" ? v : "center";
};
const withAlign = (
  map: Record<string, Align> | undefined,
  key: string,
  value: Align,
): Record<string, Align> => {
  const next: Record<string, Align> = { ...(map ?? {}) };
  if (value === "center") delete next[key];
  else next[key] = value;
  return next;
};

/** One-tap slogan presets — bilingual so the Owner picks what matches the
 *  receipt language. Same list the web spotlight card offers. */
const SLOGAN_PRESETS = [
  "شكراً لتسوقكم معنا",
  "شكراً لثقتكم بنا ❤️",
  "نتمنى زيارتكم مرة أخرى",
  "Thank you for shopping with us",
];

/** Same id shape as the web designer: matches the repo's /^[a-z0-9]{6,32}$/. */
const newCustomId = () => Math.random().toString(36).slice(2, 10);
const isCustom = (k: ReceiptBlockKey): k is `custom:${string}` => k.startsWith("custom:");
const customId = (k: ReceiptBlockKey) => k.slice("custom:".length);

const LOGO_PX = { small: 40, medium: 64, large: 96 } as const;

export default function ReceiptSettingsScreen() {
  const qc = useQueryClient();
  const me = useSession((s) => s.me);
  const branchId = me?.branch.id ?? null;
  const isOwner = me?.isOwner ?? false;

  const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ["shop-settings", branchId],
    queryFn: () => settings.getShopSettings(api),
    enabled: isOwner,
  });
  const server = q.data?.data ?? null;
  const logo = useLogoPicker(() => qc.invalidateQueries({ queryKey: ["shop-settings"] }));

  // Receipt-page fields include shopPhone, which lives in the Store-info
  // namespace schema-side but is edited from here too (phone is one of the
  // identity rows the Owner asked to configure in one place).
  const RECEIPT_PAGE_FIELDS = useMemo(
    () => [...settings.RECEIPT_SETTINGS_FIELDS, "shopPhone" as const],
    [],
  );
  const dirty = useMemo(
    () =>
      !!server &&
      !!draft &&
      !settings.settingsFieldsEqual(server, draft, RECEIPT_PAGE_FIELDS),
    [server, draft, RECEIPT_PAGE_FIELDS],
  );

  // Seed from the server; re-seed on refetch only while nothing is edited.
  useEffect(() => {
    if (server && (!draft || !dirty)) setDraft(pickDraft(server));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server]);

  const update = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((d) => (d ? { ...d, [key]: value } : d));

  const save = useMutation({
    mutationFn: async () => {
      if (!server || !draft) return;
      const patch = settings.diffSettings(server, draft, RECEIPT_PAGE_FIELDS);
      await settings.updateShopSettings(api, patch);
    },
    onSuccess: async () => {
      setNotice({ tone: "ok", text: t("app.settingsPage.toast.saveSuccess") });
      setEditingId(null);
      await qc.invalidateQueries({ queryKey: ["shop-settings"] });
    },
    onError: (e) => {
      const text =
        e instanceof ApiError && e.kind === "forbidden"
          ? t("mobile.common.forbidden")
          : t("app.settingsPage.toast.saveFailed");
      setNotice({ tone: "err", text });
    },
  });

  const forbidden = q.error instanceof ApiError && q.error.kind === "forbidden";

  // ---- block order helpers (mirror ReceiptDesigner.tsx) -------------------
  // No client-side fallback to DEFAULT_RECEIPT_BLOCK_ORDER here, unlike the
  // web designer: the server already returns the default for a never-
  // customised (null) column, and the printed receipt walks the saved array
  // verbatim. An explicit [] therefore means "everything hidden" and must be
  // shown as the empty receipt — otherwise hiding the last block would make
  // all seven defaults reappear while the draft (and the save) is [].
  const order: ReceiptBlockKey[] = draft ? draft.receiptBlockOrder : [];
  const visible = new Set<string>(order);
  const hiddenFixed = settings.RECEIPT_FIXED_BLOCKS.filter((k) => !visible.has(k));
  const hiddenCustom = draft
    ? Object.entries(draft.receiptCustomBlocks).filter(([id]) => !visible.has(`custom:${id}`))
    : [];

  const move = (from: number, to: number) => {
    if (to < 0 || to >= order.length) return;
    const next = [...order];
    const [k] = next.splice(from, 1);
    next.splice(to, 0, k);
    update("receiptBlockOrder", next);
  };
  const hideBlock = (k: ReceiptBlockKey) =>
    update("receiptBlockOrder", order.filter((x) => x !== k));
  const showBlock = (k: ReceiptBlockKey) => {
    if (!order.includes(k)) update("receiptBlockOrder", [...order, k]);
  };
  const upsertCustom = (id: string, patch: Partial<ReceiptCustomBlock>) => {
    if (!draft) return;
    const cur = draft.receiptCustomBlocks[id] ?? { text: "", align: "center" as const };
    update("receiptCustomBlocks", { ...draft.receiptCustomBlocks, [id]: { ...cur, ...patch } });
  };
  const addCustom = () => {
    if (!draft) return;
    const id = newCustomId();
    setDraft({
      ...draft,
      receiptCustomBlocks: {
        ...draft.receiptCustomBlocks,
        [id]: { text: t("app.receiptDesigner.blockBody.newTextDefault"), align: "center" },
      },
      receiptBlockOrder: [...order, `custom:${id}`],
    });
    setEditingId(id);
  };
  const deleteCustom = (id: string) => {
    if (!draft) return;
    const { [id]: _gone, ...rest } = draft.receiptCustomBlocks;
    void _gone;
    setDraft({
      ...draft,
      receiptCustomBlocks: rest,
      receiptBlockOrder: order.filter((k) => k !== `custom:${id}`),
    });
    if (editingId === id) setEditingId(null);
  };
  const restoreOrder = () =>
    update("receiptBlockOrder", [...settings.DEFAULT_RECEIPT_BLOCK_ORDER]);

  const blockLabel = (k: ReceiptBlockKey) => {
    if (isCustom(k)) {
      const b = draft?.receiptCustomBlocks[customId(k)];
      if (!b) return t("app.receiptDesigner.blockBody.customDeletedMark");
      return b.text.trim() || t("app.receiptDesigner.blockBody.customEmpty");
    }
    return t(`app.receiptDesigner.blockLabels.${k}`);
  };

  return (
    <Screen onRefresh={() => void q.refetch()} refreshing={q.isRefetching}>
      <SettingsHeader
        parentLabel={t("app.settingsPage.title")}
        title={t("app.settingsPage.receiptCard.heading")}
        subtitle={t("app.settingsPage.receiptCard.subhead")}
        fallback="/settings"
      />

      {notice ? (
        <Pressable onPress={() => setNotice(null)}>
          <Text
            style={[styles.notice, notice.tone === "ok" ? styles.noticeOk : styles.noticeErr]}
          >
            {notice.text}
          </Text>
        </Pressable>
      ) : null}

      {!isOwner || forbidden ? (
        <Card>
          <Text style={styles.hint}>{t("mobile.common.ownerOnly")}</Text>
        </Card>
      ) : q.isError ? (
        <Card>
          <Text style={styles.hint}>{t("mobile.settings.loadFailed")}</Text>
          <Button
            label={t("mobile.settings.retry")}
            variant="outline"
            onPress={() => void q.refetch()}
            style={{ marginTop: spacing.md }}
          />
        </Card>
      ) : !server || !draft ? (
        <>
          <SkeletonFormField />
          <SkeletonFormField />
          <SkeletonFormField />
        </>
      ) : (
        <>
          {/* المعاينة المباشرة */}
          <Card title={t("mobile.settings.receiptPreview")}>
            <View testID="receipt-preview">
              <ReceiptPreview server={server} draft={draft} order={order} />
            </View>
            <Text style={[styles.hint, { marginTop: spacing.sm }]}>
              {t("mobile.settings.fontNote")}
            </Text>
          </Card>

          {/* هوية الفاتورة — نص + مفتاح إظهار + محاذاة لكل سطر. السطر
              يختفي لو النص فاضي أو لو المفتاح مُقفل. الشعار في بطاقة بارزة
              أعلى القسم عشان صاحب المتجر يلاحظه فورًا. */}
          <Card title={t("app.settingsPage.receiptCard.identityHeading")}>
            <Text style={[styles.hint, { marginBottom: spacing.sm }]}>
              {t("app.settingsPage.receiptCard.identitySubhead")}
            </Text>
          </Card>

          {/* الهاتف — كان على صفحة معلومات المتجر فقط. يعرض هنا كمان لأن
              صاحب المتجر طلب تعديله من مكان واحد. العمود شائع
              (shopPhone) نفسه، مش حقل جديد. */}
          <Card>
            <View style={styles.identityRowHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.identityLabel}>
                  {t("app.settingsPage.receiptCard.phoneLabel")}
                </Text>
                <Text style={styles.identityHint}>
                  {t("app.settingsPage.receiptCard.phoneHint")}
                </Text>
              </View>
              <AlignmentPicker
                value={alignOf(draft.receiptBlockAlignments, "phone")}
                onChange={(v) =>
                  update(
                    "receiptBlockAlignments",
                    withAlign(draft.receiptBlockAlignments, "phone", v),
                  )
                }
              />
            </View>
            <Field
              label=""
              placeholder={t("app.settingsPage.receiptCard.phonePlaceholder")}
              value={draft.shopPhone}
              onChangeText={(v) => update("shopPhone", v)}
              maxLength={40}
              keyboardType="phone-pad"
              ltr
            />
            <View style={[styles.identityRowHeader, { marginTop: spacing.sm }]}>
              <Text style={[styles.identityLabel, { flex: 1 }]}>
                {t("app.settingsPage.receiptCard.nameAlignmentLabel")}
              </Text>
              <AlignmentPicker
                value={alignOf(draft.receiptBlockAlignments, "name")}
                onChange={(v) =>
                  update(
                    "receiptBlockAlignments",
                    withAlign(draft.receiptBlockAlignments, "name", v),
                  )
                }
              />
            </View>
          </Card>

          {/* الشعار / رسالة الشكر — بطاقة مميزة لأن المالك طلبها كخانة بارزة. */}
          <Card>
            <View style={styles.identityRowHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.identityLabel}>
                  {t("app.settingsPage.receiptCard.sloganLabel")}
                </Text>
                <Text style={styles.identityHint}>
                  {t("app.settingsPage.receiptCard.sloganHint")}
                </Text>
              </View>
              <View style={styles.identityControls}>
                <AlignmentPicker
                  value={alignOf(draft.receiptBlockAlignments, "slogan")}
                  onChange={(v) =>
                    update(
                      "receiptBlockAlignments",
                      withAlign(draft.receiptBlockAlignments, "slogan", v),
                    )
                  }
                />
                <ShowToggle
                  checked={draft.receiptShowSlogan}
                  onChange={(v) => update("receiptShowSlogan", v)}
                  label={t("app.settingsPage.receiptCard.showToggle")}
                />
              </View>
            </View>
            <Field
              label=""
              placeholder={t("app.settingsPage.receiptCard.sloganPlaceholder")}
              value={draft.receiptSlogan}
              onChangeText={(v) => update("receiptSlogan", v)}
              maxLength={200}
              multiline
            />
            <View style={styles.sloganChips}>
              {SLOGAN_PRESETS.map((preset) => (
                <Pressable
                  key={preset}
                  onPress={() => update("receiptSlogan", preset)}
                  style={styles.sloganChip}
                  accessibilityRole="button"
                >
                  <Text style={styles.sloganChipText} numberOfLines={1}>
                    {preset}
                  </Text>
                </Pressable>
              ))}
            </View>
          </Card>

          {/* العنوان — سطر اختياري في رأس الفاتورة. */}
          <Card>
            <View style={styles.identityRowHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.identityLabel}>
                  {t("app.settingsPage.receiptCard.addressLabel")}
                </Text>
                <Text style={styles.identityHint}>
                  {t("app.settingsPage.receiptCard.addressHint")}
                </Text>
              </View>
              <View style={styles.identityControls}>
                <AlignmentPicker
                  value={alignOf(draft.receiptBlockAlignments, "address")}
                  onChange={(v) =>
                    update(
                      "receiptBlockAlignments",
                      withAlign(draft.receiptBlockAlignments, "address", v),
                    )
                  }
                />
                <ShowToggle
                  checked={draft.receiptShowAddress}
                  onChange={(v) => update("receiptShowAddress", v)}
                  label={t("app.settingsPage.receiptCard.showToggle")}
                />
              </View>
            </View>
            <Field
              label=""
              placeholder={t("app.settingsPage.receiptCard.addressPlaceholder")}
              value={draft.receiptAddress}
              onChangeText={(v) => update("receiptAddress", v)}
              maxLength={200}
              multiline
            />
          </Card>

          {/* بيانات الضرائب — السجل + البطاقة يتحكم فيهما مفتاح واحد. محاذاة
              كل سطر مستقلة لأن صاحب المتجر قد يحبّ السجل على اليمين والبطاقة
              على اليسار (أو العكس). */}
          <Card>
            <View style={styles.identityRowHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.identityLabel}>
                  {t("app.settingsPage.receiptCard.taxRegLabel")} ·{" "}
                  {t("app.settingsPage.receiptCard.taxCardLabel")}
                </Text>
              </View>
              <ShowToggle
                checked={draft.receiptShowTaxInfo}
                onChange={(v) => update("receiptShowTaxInfo", v)}
                label={t("app.settingsPage.receiptCard.showTaxToggle")}
              />
            </View>
            <View style={styles.identityRowHeader}>
              <Text style={[styles.identityLabel, { flex: 1 }]}>
                {t("app.settingsPage.receiptCard.taxRegLabel")}
              </Text>
              <AlignmentPicker
                value={alignOf(draft.receiptBlockAlignments, "taxReg")}
                onChange={(v) =>
                  update(
                    "receiptBlockAlignments",
                    withAlign(draft.receiptBlockAlignments, "taxReg", v),
                  )
                }
              />
            </View>
            <Field
              label=""
              placeholder={t("app.settingsPage.receiptCard.taxRegPlaceholder")}
              value={draft.receiptTaxRegistration}
              onChangeText={(v) => update("receiptTaxRegistration", v)}
              maxLength={80}
            />
            <View style={styles.identityRowHeader}>
              <Text style={[styles.identityLabel, { flex: 1 }]}>
                {t("app.settingsPage.receiptCard.taxCardLabel")}
              </Text>
              <AlignmentPicker
                value={alignOf(draft.receiptBlockAlignments, "taxCard")}
                onChange={(v) =>
                  update(
                    "receiptBlockAlignments",
                    withAlign(draft.receiptBlockAlignments, "taxCard", v),
                  )
                }
              />
            </View>
            <Field
              label=""
              placeholder={t("app.settingsPage.receiptCard.taxCardPlaceholder")}
              value={draft.receiptTaxCardNumber}
              onChangeText={(v) => update("receiptTaxCardNumber", v)}
              maxLength={80}
            />
          </Card>

          {/* سياسة الاستبدال — تظهر تحت سطر الشكر. */}
          <Card>
            <View style={styles.identityRowHeader}>
              <View style={{ flex: 1 }}>
                <Text style={styles.identityLabel}>
                  {t("app.settingsPage.receiptCard.returnPolicyLabel")}
                </Text>
                <Text style={styles.identityHint}>
                  {t("app.settingsPage.receiptCard.returnPolicyHint")}
                </Text>
              </View>
              <View style={styles.identityControls}>
                <AlignmentPicker
                  value={alignOf(draft.receiptBlockAlignments, "returnPolicy")}
                  onChange={(v) =>
                    update(
                      "receiptBlockAlignments",
                      withAlign(draft.receiptBlockAlignments, "returnPolicy", v),
                    )
                  }
                />
                <ShowToggle
                  checked={draft.receiptShowReturnPolicy}
                  onChange={(v) => update("receiptShowReturnPolicy", v)}
                  label={t("app.settingsPage.receiptCard.showToggle")}
                />
              </View>
            </View>
            <Field
              label=""
              placeholder={t("app.settingsPage.receiptCard.returnPolicyPlaceholder")}
              value={draft.receiptReturnPolicy}
              onChangeText={(v) => update("receiptReturnPolicy", v)}
              maxLength={500}
              multiline
            />
          </Card>

          {/* بادئة رقم الفاتورة — بدون مفتاح إظهار (دائمًا يظهر رقم ما). */}
          <Card>
            <Text style={styles.identityLabel}>
              {t("app.settingsPage.receiptCard.referencePrefixLabel")}
            </Text>
            <Text style={styles.identityHint}>
              {t("app.settingsPage.receiptCard.referencePrefixHint")}
            </Text>
            <Field
              label=""
              placeholder={t("app.settingsPage.receiptCard.referencePrefixPlaceholder")}
              value={draft.receiptReferencePrefix}
              onChangeText={(v) =>
                update(
                  "receiptReferencePrefix",
                  v.replace(/[^A-Za-z0-9-]/g, "").toUpperCase().slice(0, 8),
                )
              }
              maxLength={8}
              autoCapitalize="characters"
            />
            <Text style={styles.identityHint}>
              {t("app.settingsPage.receiptCard.emptyHidesHint")}
            </Text>
          </Card>

          {/* لغة الفاتورة */}
          <Card title={t("app.settingsPage.receiptCard.language")}>
            <Segmented
              items={settings.RECEIPT_LANGUAGES.map((k) => ({
                key: k,
                label: t(`app.settingsPage.receiptLanguage.${k}`),
              }))}
              value={draft.receiptLanguage}
              onChange={(v) => update("receiptLanguage", v)}
            />
            <Text style={[styles.hint, { marginTop: spacing.sm }]}>
              {t(`app.settingsPage.receiptLanguage.${draft.receiptLanguage}Hint`)}
            </Text>
          </Card>

          {/* الشعار: الشعار الحالي + إظهار/إخفاء + الحجم */}
          <Card title={t("mobile.settings.logoCardTitle")}>
            <View style={styles.logoRow}>
              <View style={styles.logoThumb}>
                {server.receiptLogoUrl ? (
                  <Image
                    source={{ uri: server.receiptLogoUrl }}
                    style={styles.logoThumbImg}
                    resizeMode="contain"
                    accessibilityLabel={t("mobile.settings.logoCardTitle")}
                  />
                ) : (
                  <Camera size={22} color={colors.textSecondary} />
                )}
              </View>
              <View style={{ flex: 1 }}>
                <ToggleRow
                  testID="receipt-toggle-logo"
                  label={t("mobile.settings.showLogo")}
                  hint={
                    server.receiptLogoUrl
                      ? undefined
                      : `${t("app.receiptDesigner.logoEmptyTitle")} ${t("app.receiptDesigner.logoEmptySubtitle")}`
                  }
                  value={draft.receiptLogoSize !== "hidden"}
                  onValueChange={(v) => update("receiptLogoSize", v ? "small" : "hidden")}
                />
              </View>
            </View>
            {draft.receiptLogoSize !== "hidden" ? (
              <>
                <Text style={[styles.hint, { marginTop: spacing.sm }]}>
                  {t("app.settingsPage.receiptCard.logoSize")}
                </Text>
                <View style={styles.chips}>
                  {settings.RECEIPT_LOGO_SIZES.filter((k) => k !== "hidden").map((k) => (
                    <Chip
                      key={k}
                      label={t(`app.settingsPage.receiptLogoSize.${k}`)}
                      active={draft.receiptLogoSize === k}
                      onPress={() => update("receiptLogoSize", k)}
                    />
                  ))}
                </View>
                <Text style={[styles.hint, { marginTop: spacing.sm }]}>
                  {t("app.settingsPage.receiptCard.logoHint")}
                </Text>
              </>
            ) : null}
            <Text style={styles.hint}>{t("mobile.settings.logoHint")}</Text>
            <Pressable
                onPress={() => void logo.pick()}
                disabled={logo.status === "uploading"}
                accessibilityRole="button"
                accessibilityLabel={server.receiptLogoUrl ? t("mobile.settings.changeLogo") : t("mobile.settings.addLogo")}
                style={({ pressed }) => [styles.logoBtn, (pressed || logo.status === "uploading") && styles.logoBtnPressed]}
              >
                {logo.status === "uploading" ? (
                  <ActivityIndicator size="small" color={colors.accent} />
                ) : (
                  <Camera size={18} color={colors.accent} />
                )}
                <Text style={styles.logoBtnText}>
                  {logo.status === "uploading"
                    ? t("mobile.settings.logoUploading")
                    : server.receiptLogoUrl
                      ? t("mobile.settings.changeLogo")
                      : t("mobile.settings.addLogo")}
                </Text>
              </Pressable>
              {logo.message ? (
                <Text style={[styles.logoMsg, logo.status === "error" && styles.logoMsgError]}>{logo.message}</Text>
              ) : null}
          </Card>

          {/* الخط */}
          <Card title={t("app.receiptDesigner.fontLabel")}>
            <View style={styles.fontList}>
              {settings.RECEIPT_FONT_FAMILIES.map((f) => {
                const active = draft.receiptFontFamily === f;
                return (
                  <Pressable
                    key={f}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: active }}
                    onPress={() => update("receiptFontFamily", f)}
                    style={[styles.fontRow, active && styles.fontRowActive]}
                  >
                    <View style={styles.fontBody}>
                      <Text style={styles.fontName}>{f.charAt(0).toUpperCase() + f.slice(1)}</Text>
                      <Text style={styles.hint}>{t(`app.receiptDesigner.fonts.${f}`)}</Text>
                    </View>
                    {active ? (
                      <Text style={styles.fontSelected}>{t("app.receiptDesigner.fontSelected")}</Text>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          </Card>

          {/* نص التذييل */}
          <Card>
            <Field
              label={t("app.settingsPage.receiptCard.footerLabel")}
              value={draft.receiptFooterText}
              onChangeText={(v) => update("receiptFooterText", v)}
              placeholder={t("app.settingsPage.receiptCard.footerPlaceholder")}
              maxLength={settings.RECEIPT_FOOTER_MAX}
              multiline
              numberOfLines={3}
            />
            <Text style={[styles.hint, { marginTop: spacing.xs }]}>
              {t("app.settingsPage.receiptCard.footerCount", {
                n: String(draft.receiptFooterText.length),
              })}
            </Text>
          </Card>

          {/* النقاط على الفاتورة */}
          <Card>
            <ToggleRow
              testID="receipt-toggle-loyalty"
              label={t("app.settingsPage.receiptCard.showLoyalty")}
              hint={t("app.settingsPage.receiptCard.showLoyaltyHint")}
              value={draft.receiptShowLoyalty}
              onValueChange={(v) => update("receiptShowLoyalty", v)}
            />
          </Card>

          {/* ترتيب الأقسام */}
          <Card title={t("mobile.settings.blocksTitle")}>
            <Text style={styles.hint}>{t("mobile.settings.blocksHint")}</Text>
            {order.length === 0 ? (
              <Text style={[styles.hint, { marginTop: spacing.md }]}>
                {t("app.receiptDesigner.emptyReceipt")}
              </Text>
            ) : (
              <View style={styles.blockList}>
                {order.map((k, i) => {
                  const custom = isCustom(k);
                  const id = custom ? customId(k) : null;
                  const editing = id !== null && editingId === id;
                  return (
                    <View key={k} style={styles.blockWrap}>
                      <View style={styles.blockRow}>
                        <View style={styles.arrows}>
                          <IconButton
                            label={t("mobile.settings.moveUp")}
                            disabled={i === 0}
                            onPress={() => move(i, i - 1)}
                          >
                            <CaretUp size={16} color={i === 0 ? colors.border : colors.text} />
                          </IconButton>
                          <IconButton
                            label={t("mobile.settings.moveDown")}
                            disabled={i === order.length - 1}
                            onPress={() => move(i, i + 1)}
                          >
                            <CaretDown
                              size={16}
                              color={i === order.length - 1 ? colors.border : colors.text}
                            />
                          </IconButton>
                        </View>
                        <View style={styles.blockBody}>
                          <Text numberOfLines={1} style={styles.blockLabel}>
                            {blockLabel(k)}
                          </Text>
                          {custom ? (
                            <Text style={styles.hint}>{t("mobile.settings.customText")}</Text>
                          ) : null}
                        </View>
                        {custom && id ? (
                          <IconButton
                            label={t("app.receiptDesigner.drag.editLabel")}
                            onPress={() => setEditingId(editing ? null : id)}
                          >
                            <PencilSimple
                              size={18}
                              color={editing ? colors.accent : colors.textSecondary}
                            />
                          </IconButton>
                        ) : null}
                        <IconButton
                          label={t("app.receiptDesigner.drag.hideLabel")}
                          onPress={() => hideBlock(k)}
                        >
                          <EyeSlash size={18} color={colors.textSecondary} />
                        </IconButton>
                      </View>

                      {editing && id ? (
                        <CustomBlockEditor
                          block={draft.receiptCustomBlocks[id] ?? { text: "", align: "center" }}
                          onChange={(patch) => upsertCustom(id, patch)}
                          onDone={() => setEditingId(null)}
                          onDelete={() => deleteCustom(id)}
                        />
                      ) : null}
                    </View>
                  );
                })}
              </View>
            )}

            <View style={styles.blockActions}>
              <Pressable
                accessibilityRole="button"
                onPress={addCustom}
                style={styles.textButton}
              >
                <Plus size={14} color={colors.accent} />
                <Text style={styles.textButtonLabel}>{t("mobile.settings.customText")}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={restoreOrder}
                style={styles.textButton}
              >
                <ArrowCounterClockwise size={14} color={colors.textSecondary} />
                <Text style={[styles.textButtonLabel, { color: colors.textSecondary }]}>
                  {t("app.receiptDesigner.restoreOrder")}
                </Text>
              </Pressable>
            </View>

            {hiddenFixed.length > 0 || hiddenCustom.length > 0 ? (
              <View style={styles.hiddenWrap}>
                <Text style={styles.sectionTitle}>{t("app.receiptDesigner.hiddenTitle")}</Text>
                <View style={styles.chips}>
                  {hiddenFixed.map((k) => (
                    <Chip key={k} label={blockLabel(k)} onPress={() => showBlock(k)} />
                  ))}
                </View>
                {hiddenCustom.map(([id, b]) => (
                  <View key={id} style={styles.blockRow}>
                    <View style={styles.blockBody}>
                      <Text numberOfLines={1} style={styles.blockLabel}>
                        {b.text.trim() || t("app.receiptDesigner.blockBody.customEmpty")}
                      </Text>
                      <Text style={styles.hint}>{t("mobile.settings.customText")}</Text>
                    </View>
                    <IconButton
                      label={t("common.show")}
                      onPress={() => showBlock(`custom:${id}`)}
                    >
                      <Eye size={18} color={colors.textSecondary} />
                    </IconButton>
                    <IconButton
                      label={t("app.receiptDesigner.permanentDelete")}
                      onPress={() => deleteCustom(id)}
                    >
                      <Trash size={18} color={colors.danger} />
                    </IconButton>
                  </View>
                ))}
              </View>
            ) : null}
          </Card>

          {/* شريط الحفظ */}
          <View style={styles.saveBar}>
            <Text style={[styles.dirtyText, dirty && styles.dirtyTextActive]}>
              {dirty ? t("app.settingsPage.dirty") : t("app.settingsPage.clean")}
            </Text>
            <View style={styles.saveButtons}>
              {dirty ? (
                <Button
                  label={t("mobile.settings.discard")}
                  variant="ghost"
                  disabled={save.isPending}
                  onPress={() => {
                    setDraft(pickDraft(server));
                    setEditingId(null);
                  }}
                />
              ) : null}
              <Button
                label={t("app.settingsPage.save")}
                disabled={!dirty || save.isPending}
                loading={save.isPending}
                onPress={() => save.mutate()}
              />
            </View>
          </View>
        </>
      )}
    </Screen>
  );
}

// ---------------------------------------------------------------------------

function IconButton({
  label,
  onPress,
  disabled,
  children,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.iconButton, pressed && !disabled && styles.iconButtonPressed]}
    >
      {children}
    </Pressable>
  );
}

function CustomBlockEditor({
  block,
  onChange,
  onDone,
  onDelete,
}: {
  block: ReceiptCustomBlock;
  onChange: (patch: Partial<ReceiptCustomBlock>) => void;
  onDone: () => void;
  onDelete: () => void;
}) {
  return (
    <View style={styles.editor}>
      <Text style={styles.sectionTitle}>{t("app.receiptDesigner.editor.title")}</Text>
      <Field
        label={t("mobile.settings.customText")}
        value={block.text}
        onChangeText={(v) => onChange({ text: v })}
        placeholder={t("app.receiptDesigner.editor.placeholder")}
        maxLength={settings.CUSTOM_BLOCK_TEXT_MAX}
        multiline
        numberOfLines={2}
      />
      <Segmented
        items={settings.RECEIPT_BLOCK_ALIGNS.map((a) => ({
          key: a,
          label: t(`app.receiptDesigner.editor.align.${a}`),
        }))}
        value={block.align}
        onChange={(a) => onChange({ align: a })}
      />
      <View style={styles.editorActions}>
        <Pressable accessibilityRole="button" onPress={onDelete} style={styles.textButton}>
          <Trash size={14} color={colors.danger} />
          <Text style={[styles.textButtonLabel, { color: colors.danger }]}>
            {t("app.receiptDesigner.editor.deletePermanently")}
          </Text>
        </Pressable>
        <Button label={t("app.receiptDesigner.editor.done")} variant="outline" onPress={onDone} />
      </View>
    </View>
  );
}

/**
 * The printed-receipt mock. Labels follow `receiptLanguage`, NOT the app
 * locale — they are what the customer will see on paper, exactly as the
 * web's ReceiptCustomisationCard / ReceiptDesigner render them. Amounts go
 * through money() so the sample matches the app's real receipts.
 */
function ReceiptPreview({
  server,
  draft,
  order,
}: {
  server: ShopSettings;
  draft: Draft;
  order: ReceiptBlockKey[];
}) {
  const lang = draft.receiptLanguage;
  const tracked = lang === "en" ? p.trackedEn : null;
  // Menlo has no Arabic: iOS falls back glyph-by-glyph and the words come
  // apart. Arabic (and bilingual) paper uses Cairo; digits stay tabular.
  const q =
    lang === "en"
      ? p
      : {
          body: [p.body, pAr.body],
          small: [p.small, pAr.small],
          bold: [p.bold, pAr.bold],
          black: [p.black, pAr.black],
        };
  const T = (en: string, ar: string) =>
    lang === "en" ? en : lang === "ar" ? ar : `${en} · ${ar}`;
  const shopName = (server.shopName || "STORE").toUpperCase();
  const showLoyaltyRows = draft.receiptShowLoyalty && server.loyaltyEnabled;
  // Same digits-only "18/09/2026 - 07:32 PM" the paper prints (html.ts
  // receiptDate) — not the app-locale shortDate(): its month name follows
  // the APP locale, not receiptLanguage, and reorders under p.ltr.
  const dateString = receiptDate(new Date());
  const money = (n: number) => receiptMoney(n, lang);
  const refCode = draft.receiptReferencePrefix
    ? `${draft.receiptReferencePrefix}-A1B2C3D4E5`
    : "A1B2C3D4E5";

  const renderBlock = (key: ReceiptBlockKey) => {
    if (isCustom(key)) {
      const c = draft.receiptCustomBlocks[customId(key)];
      if (!c) {
        return <Text style={p.muted}>{t("app.receiptDesigner.blockBody.customDeletedMark")}</Text>;
      }
      // html.ts prints `text-align: left|right` — PHYSICAL sides. flex-start/end
      // follow the paper's direction, so under an Arabic paper they are swapped.
      const physicalStart = lang === "ar" ? "flex-end" : "flex-start";
      const physicalEnd = lang === "ar" ? "flex-start" : "flex-end";
      const align =
        c.align === "center" ? "center" : c.align === "left" ? physicalStart : physicalEnd;
      return (
        <View style={{ alignItems: align }}>
          <Text style={c.text ? q.body : p.muted}>
            {c.text || t("app.receiptDesigner.blockBody.customEmpty")}
          </Text>
        </View>
      );
    }
    switch (key as ReceiptFixedBlock) {
      case "logo": {
        if (draft.receiptLogoSize === "hidden") {
          return <Text style={p.muted}>{t("app.receiptDesigner.blockBody.logoHidden")}</Text>;
        }
        const px = LOGO_PX[draft.receiptLogoSize];
        return (
          <View style={p.center}>
            {server.receiptLogoUrl ? (
              <Image
                source={{ uri: server.receiptLogoUrl }}
                resizeMode="contain"
                style={{ width: px, height: px }}
              />
            ) : (
              <View style={[p.logoPlaceholder, { width: px, height: px }]} />
            )}
          </View>
        );
      }
      case "shopInfo": {
        // Identity rows honor BOTH the text ("empty = hidden") AND the per-
        // row visibility toggle AND the per-row alignment override; the mock
        // mirrors the production renderer so the Owner sees exactly what the
        // customer gets. The preview uses draft.shopPhone (not server) so
        // typing in the Phone field updates it live before save.
        const showAddr = draft.receiptShowAddress && draft.receiptAddress.trim();
        const showSlog = draft.receiptShowSlogan && draft.receiptSlogan.trim();
        const showTaxReg =
          draft.receiptShowTaxInfo && draft.receiptTaxRegistration.trim();
        const showTaxCard =
          draft.receiptShowTaxInfo && draft.receiptTaxCardNumber.trim();
        // RN Text supports textAlign "left" | "center" | "right" directly; no
        // RTL swap needed — these are physical sides (matches html.ts).
        const alignStyle = (key: string) => ({
          textAlign: alignOf(draft.receiptBlockAlignments, key) as
            | "left"
            | "center"
            | "right",
        });
        return (
          <>
            <Text style={[q.bold, tracked, alignStyle("name")]}>{shopName}</Text>
            {showAddr ? (
              <Text style={[q.small, alignStyle("address")]}>{draft.receiptAddress}</Text>
            ) : null}
            {draft.shopPhone ? (
              <Text style={[p.ltr, alignStyle("phone")]}>{T("TEL", "هاتف")}: {draft.shopPhone}</Text>
            ) : null}
            {showSlog ? (
              <Text style={[q.small, alignStyle("slogan")]}>{draft.receiptSlogan}</Text>
            ) : null}
            {showTaxReg ? (
              <Text style={[q.small, alignStyle("taxReg")]}>
                {T("TAX REG", "س.ت")}: {draft.receiptTaxRegistration}
              </Text>
            ) : null}
            {showTaxCard ? (
              <Text style={[q.small, alignStyle("taxCard")]}>
                {T("TAX CARD", "ب.ض")}: {draft.receiptTaxCardNumber}
              </Text>
            ) : null}
          </>
        );
      }
      case "purchaseDate":
        return (
          <>
            <View style={p.row}>
              <Text style={q.body}>{T("DATE", "التاريخ")}</Text>
              <Text style={[q.body, p.ltr]}>{dateString}</Text>
            </View>
            <View style={p.row}>
              <Text style={q.body}>{T("RECEIPT", "رقم الفاتورة")}</Text>
              <Text style={[q.body, p.ltr]}>#{refCode}</Text>
            </View>
            <View style={p.row}>
              <Text style={q.body}>{T("CASHIER", "الكاشير")}</Text>
              <Text style={q.body}>{T("Amr", "عمرو")}</Text>
            </View>
          </>
        );
      case "items":
        // Two items + one line discount makes the preview feel like a real
        // receipt rather than a form sample; still representative, no real
        // sale data.
        return (
          <>
            <Text style={[q.body, q.bold]}>{T("Shirt · Blue", "قميص · أزرق")}</Text>
            <View style={p.row}>
              <Text style={[q.body, p.ltr]}>2 × {money(125)}</Text>
              <Text style={[q.body, p.ltr]}>{money(250)}</Text>
            </View>
            <Text style={[q.body, q.bold, p.itemGap]}>{T("Cap · Black", "كاب · أسود")}</Text>
            <View style={p.row}>
              <Text style={[q.body, p.ltr]}>1 × {money(80)}</Text>
              <Text style={[q.body, p.ltr]}>{money(80)}</Text>
            </View>
            <View style={p.row}>
              <Text style={q.body}>{T("DISCOUNT", "الخصم")}</Text>
              <Text style={[q.body, p.ltr]}>- {money(10)}</Text>
            </View>
          </>
        );
      case "totals":
        return (
          <>
            <View style={p.row}>
              <Text style={q.body}>{T("SUBTOTAL", "المجموع")}</Text>
              <Text style={[q.body, p.ltr]}>{money(330)}</Text>
            </View>
            <View style={p.row}>
              <Text style={q.body}>{T("LINE DISCOUNTS", "خصومات الأصناف")}</Text>
              <Text style={[q.body, p.ltr]}>- {money(10)}</Text>
            </View>
            {showLoyaltyRows ? (
              <View style={p.row}>
                <Text style={q.body}>{T("CREDIT APPLIED", "رصيد مستخدم")}</Text>
                <Text style={[q.body, p.ltr]}>{money(-10)}</Text>
              </View>
            ) : null}
            <View style={p.rule} />
            <View style={p.row}>
              <Text style={[p.total, q.black]}>{T("TOTAL", "الإجمالي")}</Text>
              <Text style={[p.total, q.black, tracked, p.ltr]}>{money(showLoyaltyRows ? 310 : 320)}</Text>
            </View>
            <View style={p.row}>
              <Text style={[q.body, q.bold]}>{T("PAYMENT", "الدفع")}</Text>
              <Text style={[q.body, q.bold]}>{T("Cash", "كاش")}</Text>
            </View>
          </>
        );
      case "loyalty":
        return showLoyaltyRows ? (
          <View style={p.row}>
            <Text style={q.body}>{T("POINTS EARNED", "نقاط مكتسبة")}</Text>
            <Text style={[q.body, p.ltr]}>+9</Text>
          </View>
        ) : (
          <Text style={p.muted}>{t("app.receiptDesigner.blockBody.loyaltyDisabled")}</Text>
        );
      case "footer": {
        const showPol =
          draft.receiptShowReturnPolicy && draft.receiptReturnPolicy.trim();
        const alignStyle = (key: string) => ({
          textAlign: alignOf(draft.receiptBlockAlignments, key) as
            | "left"
            | "center"
            | "right",
        });
        return (
          <>
            {showPol ? (
              <Text style={[q.body, q.bold, alignStyle("returnPolicy")]}>{draft.receiptReturnPolicy}</Text>
            ) : null}
            {draft.receiptFooterText ? (
              <Text style={[q.body, q.bold, alignStyle("footerText")]}>{draft.receiptFooterText}</Text>
            ) : null}
            {showPol || draft.receiptFooterText ? <View style={p.hr} /> : null}
            <Text style={[q.body, tracked, p.center]}>
              {T("THANK YOU FOR SHOPPING WITH US", "شكراً لتسوقكم معنا")}
            </Text>
          </>
        );
      }
      default:
        return null;
    }
  };

  // The paper reads in the RECEIPT language, not the app locale: html.ts sets
  // `dir` from receiptLanguage ("both" prints LTR), so the mock does the same.
  // Yoga propagates this direction to every row and Text below, and Fabric's
  // textAlign swap (theme/rtl.ts) makes the `...RTL_TEXT` starts follow it —
  // no per-Text locale read needed.
  return (
    <View style={p.paperWrap}>
      <View style={[p.paper, directionStyle(lang === "ar")]}>
        {order.length === 0 ? (
          <Text style={p.muted}>{t("app.receiptDesigner.emptyReceipt")}</Text>
        ) : (
          order.map((k, i) => (
            <View key={k}>
              {i > 0 && order[i - 1] !== "logo" ? <View style={p.hr} /> : null}
              {renderBlock(k)}
            </View>
          ))
        )}
      </View>
    </View>
  );
}

// Receipt paper mock. Ink and ground come from the same tokens as the rest of
// the app (colors.text on colors.bg) so the paper is themable/auditable in one
// place; the paper still reads as thermal print because the block styles
// below are what carry the look, not a private palette.
const PAPER_INK = colors.text;
const PAPER_BG = colors.bg;
// The paper's face (html.ts): DejaVu Sans Mono — Menlo on iOS is the same
// design; Android's "monospace" is its sibling. Arabic falls back to the OS.
const PAPER_MONO = Platform.select({ ios: "Menlo", default: "monospace" });
const PAPER_MONO_BOLD = Platform.select({ ios: "Menlo-Bold", default: "monospace" });
const pAr = StyleSheet.create({
  body: { fontFamily: fonts.regular, fontVariant: ["tabular-nums"] },
  small: { fontFamily: fonts.regular, fontVariant: ["tabular-nums"] },
  bold: { fontFamily: fonts.bold, fontVariant: ["tabular-nums"] },
  black: { fontFamily: fonts.bold },
});
const p = StyleSheet.create({
  paperWrap: {
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colors.border,
    borderRadius: radius.lg,
    backgroundColor: colors.neutralTint,
    padding: spacing.md,
    alignItems: "center",
  },
  paper: {
    width: "100%",
    maxWidth: 320,
    backgroundColor: PAPER_BG,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.md,
    gap: 2,
  },
  body: { ...RTL_TEXT, fontFamily: PAPER_MONO, fontSize: 11.5, color: PAPER_INK, lineHeight: 17 },
  small: { ...RTL_TEXT, fontFamily: PAPER_MONO, fontSize: 10.5, color: PAPER_INK, lineHeight: 15 },
  bold: { ...RTL_TEXT, fontFamily: PAPER_MONO_BOLD, fontWeight: "700", fontSize: 12, color: PAPER_INK, lineHeight: 18 },
  total: { ...RTL_TEXT, fontSize: 15, color: PAPER_INK, lineHeight: 21 },
  itemGap: { marginTop: 6 },
  // No letterSpacing here: tracking pulls Arabic's cursive joins apart. It is
  // applied per render (`tracked`) only when the labels are English.
  black: { ...RTL_TEXT, fontFamily: PAPER_MONO_BOLD, fontWeight: "700" },
  trackedEn: { letterSpacing: 1 },
  center: { textAlign: "center", alignItems: "center", alignSelf: "stretch" },
  // Thermal-print convention, mirrors html.ts `.num { direction: ltr }`: money,
  // date and phone cells are one LTR run so the paper and this preview agree
  // ("100.00 ج.م", leading "-" and "+" kept in place) even under Arabic labels.
  ltr: { writingDirection: "ltr", fontVariant: ["tabular-nums"] },
  muted: { fontFamily: fonts.regular, fontSize: 10, color: colors.textSecondary, textAlign: "center" },
  row: { flexDirection: "row", justifyContent: "space-between", gap: spacing.sm },
  // Dashed between blocks, solid above TOTAL — as on the paper.
  hr: { borderTopWidth: 1, borderStyle: "dashed", borderColor: PAPER_INK, marginVertical: 6 },
  rule: { height: 1.5, backgroundColor: PAPER_INK, marginVertical: 5 },
  logoPlaceholder: { backgroundColor: colors.neutralTint, borderRadius: radius.md, marginBottom: 4 },
});

const styles = StyleSheet.create({
  logoBtn: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: spacing.xs,
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing.md,
    borderRadius: radius.full,
    backgroundColor: colors.accentLight,
    marginTop: spacing.sm,
  },
  logoBtnPressed: { opacity: 0.7 },
  logoBtnText: { ...RTL_TEXT, fontFamily: fonts.medium, fontSize: 13, color: colors.accent },
  logoRow: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  logoThumb: {
    width: 64,
    height: 64,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.neutralTint,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  logoThumbImg: { width: 56, height: 56 },
  logoMsg: { fontFamily: fonts.regular, fontSize: 13, color: colors.success, marginTop: spacing.xs, ...RTL_TEXT },
  logoMsgError: { color: colors.danger },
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

  sectionTitle: { fontFamily: fonts.semibold, fontSize: 15, color: colors.text, ...RTL_TEXT },
  hint: {
    fontFamily: fonts.regular,
    fontSize: 12,
    color: colors.textSecondary,
    lineHeight: 20,
    ...RTL_TEXT,
  },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginTop: spacing.xs },

  fontList: { gap: spacing.sm },
  fontRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    backgroundColor: colors.bg,
  },
  fontRowActive: { borderColor: colors.accent, backgroundColor: colors.accentLight },
  fontBody: { flex: 1, minWidth: 0 },
  fontName: { ...RTL_TEXT, fontFamily: fonts.semibold, fontSize: 15, color: colors.text },
  fontSelected: { ...RTL_TEXT, fontFamily: fonts.medium, fontSize: 12, color: colors.accent },

  blockList: { gap: spacing.sm, marginTop: spacing.md },
  blockWrap: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    backgroundColor: colors.bg,
    overflow: "hidden",
  },
  blockRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
  },
  // Side by side, each a full MIN_TOUCH square with no hitSlop, so the two
  // targets never overlap (stacked 28pt buttons + 6pt slop used to).
  arrows: { flexDirection: "row" },
  blockBody: { flex: 1, minWidth: 0 },
  blockLabel: { fontFamily: fonts.medium, fontSize: 14, color: colors.text, ...RTL_TEXT },
  iconButton: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radius.md,
  },
  iconButtonPressed: { backgroundColor: colors.accentLight },

  blockActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  textButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing.sm,
  },
  textButtonLabel: { ...RTL_TEXT, fontFamily: fonts.medium, fontSize: 13, color: colors.accent },

  hiddenWrap: {
    marginTop: spacing.md,
    paddingTop: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    gap: spacing.xs,
  },

  editor: {
    gap: spacing.md,
    padding: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.neutralTint,
  },
  editorActions: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: spacing.sm,
  },

  saveBar: {
    gap: spacing.sm,
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  dirtyText: { fontFamily: fonts.regular, fontSize: 12, color: colors.textSecondary, ...RTL_TEXT },
  dirtyTextActive: { ...RTL_TEXT, color: colors.warningStrong, fontFamily: fonts.medium },
  saveButtons: { flexDirection: "row", justifyContent: "flex-end", gap: spacing.sm, minHeight: MIN_TOUCH },

  // Identity card header — label + hint on the start, show-toggle on the end.
  identityRowHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.md,
    marginBottom: spacing.sm,
  },
  identityLabel: {
    ...RTL_TEXT,
    fontFamily: fonts.semibold,
    fontSize: 14,
    color: colors.text,
  },
  identityHint: {
    ...RTL_TEXT,
    fontFamily: fonts.regular,
    fontSize: 11,
    color: colors.textSecondary,
    marginTop: 2,
  },
  // Native switch mimic — the app has no Switch wrapper so render the chrome
  // here. Matches the web ShowToggle visually (track + thumb slides to end).
  showToggleWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
  showToggleLabel: {
    ...RTL_TEXT,
    fontFamily: fonts.regular,
    fontSize: 11,
    color: colors.textSecondary,
  },
  showToggleTrack: {
    width: 36,
    height: 20,
    borderRadius: 10,
    justifyContent: "center",
    padding: 2,
  },
  showToggleTrackOn: { backgroundColor: colors.accent },
  showToggleTrackOff: { backgroundColor: colors.border },
  showToggleThumb: {
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: colors.card,
  },
  showToggleThumbOn: { alignSelf: "flex-end" },
  showToggleThumbOff: { alignSelf: "flex-start" },

  sloganChips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs, marginTop: spacing.sm },
  sloganChip: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.bg,
  },
  sloganChipText: {
    ...RTL_TEXT,
    fontFamily: fonts.regular,
    fontSize: 12,
    color: colors.text,
  },

  // Row for controls on the right of an identity card header (alignment
  // picker + show toggle together, or either alone).
  identityControls: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  alignPickerWrap: {
    flexDirection: "row",
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    overflow: "hidden",
  },
  alignPickerBtn: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
    backgroundColor: colors.card,
  },
  alignPickerBtnActive: {
    backgroundColor: colors.accent,
  },
  alignPickerGlyph: {
    fontFamily: fonts.medium,
    fontSize: 12,
    color: colors.textSecondary,
  },
  alignPickerGlyphActive: {
    color: colors.card,
  },
});

/** 3-way alignment picker using Phosphor TextAlign icons. Previously used
 *  the ⯇ ◆ ⯈ glyphs (U+2BC7–8), but the system font has no coverage for
 *  those codepoints on iOS/Android so they rendered as ? boxes. The Phosphor
 *  SVGs always render — same icon set the rest of the app uses. */
function AlignmentPicker({
  value,
  onChange,
}: {
  value: Align;
  onChange: (v: Align) => void;
}) {
  type IconT = typeof TextAlignLeft;
  const options: { v: Align; Icon: IconT; label: string }[] = [
    { v: "left", Icon: TextAlignLeft, label: t("app.settingsPage.receiptCard.alignLeft") },
    { v: "center", Icon: TextAlignCenter, label: t("app.settingsPage.receiptCard.alignCenter") },
    { v: "right", Icon: TextAlignRight, label: t("app.settingsPage.receiptCard.alignRight") },
  ];
  return (
    <View style={styles.alignPickerWrap} accessibilityRole="radiogroup">
      {options.map(({ v, Icon, label }) => {
        const active = value === v;
        return (
          <Pressable
            key={v}
            onPress={() => onChange(v)}
            accessibilityRole="radio"
            accessibilityLabel={label}
            accessibilityState={{ selected: active }}
            style={[styles.alignPickerBtn, active && styles.alignPickerBtnActive]}
          >
            <Icon
              size={16}
              color={active ? colors.card : colors.textSecondary}
              weight={active ? "bold" : "regular"}
            />
          </Pressable>
        );
      })}
    </View>
  );
}

/** Show/hide switch for an identity row. Pressed → flips the boolean; the
 *  draft bubbles to the parent and the receipt preview + real print follow. */
function ShowToggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <Pressable
      onPress={() => onChange(!checked)}
      accessibilityRole="switch"
      accessibilityState={{ checked }}
      style={styles.showToggleWrap}
    >
      <Text style={styles.showToggleLabel}>{label}</Text>
      <View
        style={[
          styles.showToggleTrack,
          checked ? styles.showToggleTrackOn : styles.showToggleTrackOff,
        ]}
      >
        <View
          style={[
            styles.showToggleThumb,
            checked ? styles.showToggleThumbOn : styles.showToggleThumbOff,
          ]}
        />
      </View>
    </Pressable>
  );
}
