import type { ReactNode } from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import { BellIcon as Bell } from "phosphor-react-native/src/icons/Bell";
import { MagnifyingGlassIcon as MagnifyingGlass } from "phosphor-react-native/src/icons/MagnifyingGlass";
import { PlusIcon as Plus } from "phosphor-react-native/src/icons/Plus";
import { WhatsappLogoIcon as WhatsappLogo } from "phosphor-react-native/src/icons/WhatsappLogo";

import { dictionaries } from "@matgary/i18n";

import { getLocale, t } from "@/i18n";
import { money } from "@/lib/format";
import { RTL_TEXT } from "@/theme/rtl";
import { colors, fonts } from "@/theme/tokens";

/**
 * Drawings of the real screens for the onboarding tour, filled with SAMPLE
 * data (a watches & sunglasses store). Purely illustrative: hidden from screen
 * readers, which get the slide's title and body instead.
 *
 * Style rule for this tour: borders and coloured text only — no tinted fills
 * behind icons, chips or rows. The single filled element is the primary
 * button, because the real screen has one.
 */

/** Arrays can't go through t(); read them from the live dictionary. */
const illus = () => dictionaries[getLocale()].mobile.bold.tour.illus;

const LTR = { writingDirection: "ltr" } as const;
const ink = colors.text;

function Head({ title }: { title: string }) {
  return (
    <View style={s.head}>
      <Text style={s.headTitle}>{title}</Text>
      <Bell size={18} color={ink} />
    </View>
  );
}

function Row({ label, value, color = ink, strong }: { label: ReactNode; value: string; color?: string; strong?: boolean }) {
  return (
    <View style={[s.row, s.rule]}>
      <Text style={[s.text, strong && s.strong]}>{label}</Text>
      <Text style={[s.value, { color }, strong && s.strongValue]}>{value}</Text>
    </View>
  );
}

function SalesIllustration() {
  const items: [string, number][] = [
    ["Casio G-Shock GA-2100", 2800],
    ["Oakley Holbrook", 1950],
    ["Seiko SKX007 Diver", 4200],
  ];
  return (
    <>
      <Head title={t("mobile.bold.tour.illus.sales")} />
      <View style={s.search}>
        <MagnifyingGlass size={16} color={colors.textSecondary} />
        <Text style={s.muted}>{t("mobile.bold.tour.illus.search")}</Text>
      </View>
      {items.map(([name, price]) => (
        <View key={name} style={[s.row, s.rule]}>
          <Text style={[s.text, s.strong, LTR]}>{name}</Text>
          <View style={s.rowEnd}>
            <Text style={s.value}>{money(price)}</Text>
            <View style={s.plus}>
              <Plus size={14} color={ink} />
            </View>
          </View>
        </View>
      ))}
      <View style={s.row}>
        <Text style={[s.text, s.strong]}>{t("mobile.bold.tour.illus.total", { n: 2 })}</Text>
        <Text style={[s.value, s.strongValue]}>{money(4750)}</Text>
      </View>
      <View style={s.fakeButton}>
        <Text style={s.fakeButtonText}>{t("mobile.bold.tour.illus.complete")}</Text>
      </View>
    </>
  );
}

function InventoryIllustration() {
  const items: { name: string; cat: string; price: number; qty: string; color: string }[] = [
    { name: "Casio G-Shock GA-2100", cat: t("mobile.bold.tour.illus.watches"), price: 2800, qty: t("mobile.bold.tour.illus.left", { n: 14 }), color: colors.successStrong },
    { name: "Ray-Ban Wayfarer", cat: t("mobile.bold.tour.illus.glasses"), price: 3400, qty: t("mobile.bold.tour.illus.lowStock", { n: 2 }), color: colors.warningStrong },
    { name: "Seiko SKX007 Diver", cat: t("mobile.bold.tour.illus.watches"), price: 4200, qty: t("mobile.bold.tour.illus.left", { n: 6 }), color: colors.successStrong },
  ];
  return (
    <>
      <Head title={t("mobile.bold.tour.illus.inventory")} />
      {items.map((it) => (
        <View key={it.name} style={s.card}>
          <View style={s.cardStart}>
            <Text style={[s.text, s.strong, LTR]}>{it.name}</Text>
            <Text style={s.small}>{it.cat}</Text>
          </View>
          <View style={s.cardEnd}>
            <Text style={[s.value, s.strongValue]}>{money(it.price)}</Text>
            <Text style={[s.small, { color: it.color, fontFamily: fonts.bold }]}>{it.qty}</Text>
          </View>
        </View>
      ))}
    </>
  );
}

function ProfitIllustration() {
  const periods = illus().periods;
  return (
    <>
      <Head title={t("mobile.bold.tour.illus.pnl")} />
      <View style={s.chips}>
        {periods.map((p, i) => (
          <View key={p} style={[s.chip, i === 2 && s.chipOn]}>
            <Text style={[s.chipText, i === 2 && s.chipTextOn]}>{p}</Text>
          </View>
        ))}
      </View>
      <Row label={t("mobile.bold.tour.illus.grossSales")} value={money(158350)} />
      <Row label={t("mobile.bold.tour.illus.discounts")} value={money(-6739)} color={colors.danger} />
      <Row label={t("mobile.bold.tour.illus.returns")} value={money(-13600)} color={colors.danger} />
      <Row label={t("mobile.bold.tour.illus.cogs")} value={money(-104900)} color={colors.danger} />
      <Row label={t("mobile.bold.tour.illus.opex")} value={money(-21270)} color={colors.danger} />
      <View style={s.row}>
        <Text style={[s.text, s.strong]}>{t("mobile.bold.tour.illus.netProfit")}</Text>
        <Text style={[s.value, s.strongValue, { color: colors.successStrong }]}>{money(11841)}</Text>
      </View>
    </>
  );
}

function AmrIllustration() {
  const customers = illus().customers;
  const amounts = [6400, 3150, 2900];
  return (
    <>
      <View style={[s.head, s.rule, s.headLeft]}>
        <Image source={require("@/assets/images/amr.png")} style={s.avatar} />
        <Text style={s.headTitle}>{t("mobile.bold.tour.illus.amr")}</Text>
        <Text style={s.small}>{t("mobile.bold.tour.illus.amrSub")}</Text>
      </View>
      <View style={s.question}>
        <Text style={[s.text, s.semibold]}>{t("mobile.bold.tour.illus.amrQuestion")}</Text>
      </View>
      <Text style={[s.text, s.lh]}>{t("mobile.bold.tour.illus.amrAnswer", { amount: money(6400) })}</Text>
      <View style={s.box}>
        {customers.map((c, i) => (
          <View key={c} style={s.row}>
            <Text style={s.text}>{c}</Text>
            <Text style={s.value}>{money(amounts[i] ?? 0)}</Text>
          </View>
        ))}
      </View>
    </>
  );
}

function DigestIllustration({ storeName }: { storeName: string }) {
  return (
    <>
      <View style={[s.head, s.rule, s.headLeft]}>
        <WhatsappLogo size={22} color={colors.successStrong} />
        <Text style={s.headTitle}>{t("mobile.bold.tour.illus.digestFrom")}</Text>
      </View>
      <View style={s.message}>
        <Text style={[s.text, s.strong]}>
          {storeName
            ? t("mobile.bold.tour.illus.digestTitle", { store: storeName })
            : t("mobile.bold.tour.illus.digestTitle", { store: "" }).replace(/\s*—\s*$/, "")}
        </Text>
        <Text style={s.text}>{t("mobile.bold.tour.illus.digestSales", { amount: money(63641) })}</Text>
        <Text style={s.text}>{t("mobile.bold.tour.illus.digestTop", { name: "Seiko SKX007" })}</Text>
        <Text style={[s.text, { color: colors.warningStrong, fontFamily: fonts.bold }]}>
          {t("mobile.bold.tour.illus.digestAlert")}
        </Text>
        <Text style={[s.small, s.time]}>{t("mobile.bold.tour.illus.digestTime")}</Text>
      </View>
      <View style={[s.card, s.cardTight]}>
        <Text style={[s.text, s.strong]}>{t("mobile.bold.tour.illus.digestSchedule")}</Text>
        <Text style={[s.value, s.strongValue, s.underline]}>{t("mobile.bold.tour.illus.digestTime")}</Text>
      </View>
    </>
  );
}

/** Slide index → drawing. Same order as `mobile.bold.tour.slides`. */
export function TourIllustration({ index, storeName }: { index: number; storeName: string }) {
  const body = [
    <SalesIllustration key="0" />,
    <InventoryIllustration key="1" />,
    <ProfitIllustration key="2" />,
    <AmrIllustration key="3" />,
    <DigestIllustration key="4" storeName={storeName} />,
  ][index];
  return (
    <View style={s.frame} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {body}
    </View>
  );
}

const s = StyleSheet.create({
  frame: {
    flex: 1,
    borderWidth: 1,
    borderBottomWidth: 0,
    borderColor: ink,
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 16,
    paddingTop: 16,
    gap: 8,
    overflow: "hidden",
  },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingBottom: 6 },
  headLeft: { justifyContent: "flex-start", gap: 8, paddingBottom: 10 },
  headTitle: { ...RTL_TEXT, fontFamily: fonts.extrabold, fontSize: 18, color: ink },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingVertical: 7 },
  rowEnd: { flexDirection: "row", alignItems: "center", gap: 10 },
  rule: { borderBottomWidth: 1, borderBottomColor: colors.border },
  text: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 13, color: ink, flexShrink: 1 },
  semibold: { fontFamily: fonts.semibold },
  strong: { fontFamily: fonts.bold },
  lh: { lineHeight: 22 },
  value: { fontFamily: fonts.bold, fontSize: 13, color: ink },
  strongValue: { fontFamily: fonts.extrabold, fontSize: 15 },
  muted: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 13, color: colors.textSecondary },
  small: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 11, color: colors.textSecondary },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    height: 38,
    borderWidth: 1,
    borderColor: "#D6D1C7",
    borderRadius: 10,
    paddingHorizontal: 10,
  },
  plus: {
    width: 26,
    height: 26,
    borderWidth: 1,
    borderColor: ink,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  fakeButton: { height: 44, borderRadius: 8, backgroundColor: colors.accent, alignItems: "center", justifyContent: "center" },
  fakeButtonText: { fontFamily: fonts.bold, fontSize: 15, color: colors.onAccent },
  card: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  cardTight: { paddingVertical: 8 },
  cardStart: { flexShrink: 1, gap: 2 },
  cardEnd: { alignItems: "flex-end", gap: 2 },
  chips: { flexDirection: "row", gap: 6, paddingBottom: 4 },
  chip: { borderWidth: 1, borderColor: "#D6D1C7", borderRadius: 6, paddingHorizontal: 10, paddingVertical: 2 },
  chipOn: { borderColor: ink },
  chipText: { fontFamily: fonts.semibold, fontSize: 12, color: colors.textSecondary },
  chipTextOn: { fontFamily: fonts.extrabold, color: ink },
  avatar: { width: 30, height: 30, borderRadius: 15 },
  question: {
    alignSelf: "flex-start",
    maxWidth: "85%",
    borderWidth: 1,
    borderColor: ink,
    borderRadius: 14,
    borderBottomLeftRadius: 4,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  box: { borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 4 },
  message: {
    alignSelf: "flex-start",
    maxWidth: "94%",
    borderWidth: 1,
    borderColor: "#D6D1C7",
    borderRadius: 14,
    borderTopLeftRadius: 4,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 4,
  },
  time: { alignSelf: "flex-end" },
  underline: { borderBottomWidth: 2, borderBottomColor: ink },
});
