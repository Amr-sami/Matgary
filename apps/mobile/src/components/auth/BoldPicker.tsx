import { useMemo, useState, type ReactNode } from "react";
import { FlatList, Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SvgXml } from "react-native-svg";
import { CaretDownIcon as CaretDown } from "phosphor-react-native/src/icons/CaretDown";
import { CheckIcon as Check } from "phosphor-react-native/src/icons/Check";
import { MagnifyingGlassIcon as MagnifyingGlass } from "phosphor-react-native/src/icons/MagnifyingGlass";

import { matchesQuery } from "@matgary/domain/geo/arab-countries";

import { t, useLocale } from "@/i18n";
import { RTL_TEXT, directionStyle } from "@/theme/rtl";
import { MIN_TOUCH, colors, fonts, spacing } from "@/theme/tokens";
import { BOLD_RADIUS } from "@/components/auth/Bold";
import { FLAG_SVG } from "@/components/auth/flags";

/**
 * "Bold type" select: looks like BoldField (label, big value, underline) and
 * opens a bottom sheet with a search box and a list. Used by the sign-up
 * "Where is your store?" step for country and governorate.
 */

export interface PickerItem {
  id: string;
  ar: string;
  en: string;
  /** Shown before the name (a flag). */
  lead?: ReactNode;
}

/** A country flag (ISO code) in a thin frame so every flag reads as the same size. */
export function FlagMark({ code, size = 22 }: { code: string; size?: number }) {
  const xml = FLAG_SVG[code];
  const w = size + 10;
  const h = Math.round((w * 2) / 3);
  return (
    <View style={[styles.flagBox, { width: w + 2, height: h + 2 }]}>
      {xml ? <SvgXml xml={xml} width={w} height={h} preserveAspectRatio="xMidYMid slice" /> : null}
    </View>
  );
}

export function BoldSelect({
  label,
  value,
  placeholder,
  lead,
  icon,
  hint,
  onPress,
  testID,
}: {
  label: string;
  value?: string;
  placeholder: string;
  lead?: ReactNode;
  icon?: ReactNode;
  hint?: ReactNode;
  onPress: () => void;
  testID?: string;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <Pressable
        testID={testID}
        onPress={onPress}
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${value ?? placeholder}`}
        style={styles.fieldLine}
      >
        {lead ?? icon ?? null}
        <Text style={[styles.value, !value && styles.placeholder]} numberOfLines={1}>
          {value ?? placeholder}
        </Text>
        <CaretDown size={22} color={colors.text} />
      </Pressable>
      {hint}
    </View>
  );
}

export function PickerSheet({
  visible,
  title,
  note,
  items,
  selectedId,
  onSelect,
  onClose,
  testID,
}: {
  visible: boolean;
  title: string;
  note?: string;
  items: PickerItem[];
  selectedId?: string;
  onSelect: (id: string) => void;
  onClose: () => void;
  testID?: string;
}) {
  const insets = useSafeAreaInsets();
  const locale = useLocale((s) => s.locale);
  const rtl = locale === "ar";
  const [query, setQuery] = useState("");
  const shown = useMemo(() => items.filter((it) => matchesQuery(it, query)), [items, query]);

  const close = () => {
    setQuery("");
    onClose();
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={close} statusBarTranslucent>
      <View style={[styles.backdrop, directionStyle(rtl)]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityLabel={t("mobile.purchases.builder.close")} />
        <View style={[styles.sheet, { paddingBottom: insets.bottom + spacing.md }]} testID={testID}>
          <View style={styles.grabber} />
          <Text style={styles.title}>{title}</Text>
          <View style={styles.search}>
            <MagnifyingGlass size={20} color={colors.textSecondary} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder={t("mobile.bold.signup.search")}
              placeholderTextColor="#B0AAA0"
              cursorColor={colors.accent}
              selectionColor={colors.accent}
              autoCorrect={false}
              style={[styles.searchInput, { textAlign: rtl ? "right" : "left" }]}
              testID={testID ? `${testID}-search` : undefined}
            />
          </View>
          {note ? <Text style={styles.note}>{note}</Text> : null}
          <FlatList
            data={shown}
            keyExtractor={(it) => it.id}
            keyboardShouldPersistTaps="handled"
            style={styles.list}
            ListEmptyComponent={<Text style={styles.empty}>{t("mobile.bold.signup.noResults")}</Text>}
            renderItem={({ item }) => {
              const on = item.id === selectedId;
              const [name, sub] = rtl ? [item.ar, item.en] : [item.en, item.ar];
              return (
                <Pressable
                  onPress={() => {
                    setQuery("");
                    onSelect(item.id);
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ selected: on }}
                  style={styles.row}
                  testID={testID ? `${testID}-${item.id}` : undefined}
                >
                  <View style={styles.rowStart}>
                    {item.lead}
                    <View>
                      <Text style={[styles.rowName, on && styles.rowNameOn]}>{name}</Text>
                      <Text style={styles.rowSub}>{sub}</Text>
                    </View>
                  </View>
                  {on ? <Check size={22} color={colors.accent} weight="bold" /> : null}
                </Pressable>
              );
            }}
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  field: { gap: 2 },
  fieldLabel: { ...RTL_TEXT, fontFamily: fonts.bold, fontSize: 13, color: colors.textSecondary },
  fieldLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.text,
    minHeight: 52,
  },
  value: { ...RTL_TEXT, flex: 1, fontFamily: fonts.bold, fontSize: 22, color: colors.text, paddingVertical: 6 },
  placeholder: { color: "#B0AAA0" },
  flagBox: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 4,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  backdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(18,18,24,0.55)" },
  sheet: {
    height: "78%",
    backgroundColor: colors.bg,
    borderTopLeftRadius: BOLD_RADIUS,
    borderTopRightRadius: BOLD_RADIUS,
    paddingHorizontal: spacing.xxl,
    paddingTop: 10,
  },
  grabber: { alignSelf: "center", width: 40, height: 4, borderRadius: 2, backgroundColor: colors.border },
  title: { ...RTL_TEXT, fontFamily: fonts.black, fontSize: 26, lineHeight: 40, color: colors.text, marginTop: 8 },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderBottomWidth: 2,
    borderBottomColor: colors.accent,
    minHeight: MIN_TOUCH,
    marginTop: 4,
  },
  searchInput: { flex: 1, fontFamily: fonts.bold, fontSize: 17, color: colors.text, paddingVertical: 6 },
  note: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 12, color: colors.textSecondary, marginTop: 8 },
  list: { flex: 1, marginTop: 4 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 11,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    minHeight: MIN_TOUCH,
  },
  rowStart: { flexDirection: "row", alignItems: "center", gap: 14, flex: 1 },
  rowName: { ...RTL_TEXT, fontFamily: fonts.semibold, fontSize: 17, lineHeight: 26, color: colors.text },
  rowNameOn: { fontFamily: fonts.extrabold, color: colors.accent },
  rowSub: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 12, lineHeight: 18, color: colors.textSecondary },
  empty: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 14, color: colors.textSecondary, paddingVertical: 20 },
});
