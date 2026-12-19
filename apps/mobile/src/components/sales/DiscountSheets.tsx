import { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { calcLineDiscount, type DiscountType } from "@matgary/domain";

import { Chip } from "@/components/ui/Chip";
import { Field } from "@/components/ui/Field";
import { Sheet } from "@/components/ui/Sheet";
import { t } from "@/i18n";
import { money } from "@/lib/format";
import { NUMBER_TEXT_MAX, sanitizeNumberField } from "@/lib/number-field";
import type { CartLine } from "@/stores/cart";
import { RTL_TEXT } from "@/theme/rtl";
import { colors, fonts, radius, spacing } from "@/theme/tokens";

/**
 * POS discounts and price edit (owner request 2026-12-19): the web's SaleForm
 * already offered a per-line discount, an order discount and a unit-price
 * override; the app had the arithmetic but no way to enter any of them.
 * Same rules as the web and the server (api/sales/cart): % is 0–100, a fixed
 * amount cannot exceed what it discounts, and the unit price is editable only
 * with `override_price` — the server refuses a changed price without it.
 */

const toNum = (s: string) => {
  const n = Number(s.replace(",", "."));
  return Number.isFinite(n) ? n : NaN;
};

function discountError(type: DiscountType, raw: string, base: number): string | null {
  if (!raw.trim()) return null;
  const v = toNum(raw);
  if (!Number.isFinite(v) || v < 0) return t("mobile.pos.discount.invalid");
  if (type === "percentage" && v > 100) return t("mobile.pos.discount.maxPercent");
  if (type === "fixed" && v > base) return t("mobile.pos.discount.maxAmount", { max: money(base) });
  return null;
}

function TypeChips({ value, onChange, testID }: { value: DiscountType; onChange: (t: DiscountType) => void; testID: string }) {
  return (
    <View style={styles.chips}>
      <View style={styles.flex}>
        <Chip
          label={t("mobile.pos.discount.percent")}
          active={value === "percentage"}
          onPress={() => onChange("percentage")}
          testID={`${testID}-percent`}
        />
      </View>
      <View style={styles.flex}>
        <Chip
          label={t("mobile.pos.discount.amount")}
          active={value === "fixed"}
          onPress={() => onChange("fixed")}
          testID={`${testID}-fixed`}
        />
      </View>
    </View>
  );
}

function Row({ label, value, strong, good }: { label: string; value: string; strong?: boolean; good?: boolean }) {
  return (
    <View style={styles.row}>
      <Text style={[styles.rowLabel, strong && styles.rowStrong, good && styles.good]}>{label}</Text>
      <Text style={[styles.rowValue, strong && styles.rowStrong, good && styles.good]}>{value}</Text>
    </View>
  );
}

// ---------------------------------------------------------------- line sheet

export function CartLineSheet({
  line,
  canEditPrice,
  onClose,
  onSave,
}: {
  line: CartLine | null;
  canEditPrice: boolean;
  onClose: () => void;
  onSave: (patch: { pricePerUnit: number; lineDiscountType: DiscountType; lineDiscountValue: number }) => void;
}) {
  const [price, setPrice] = useState("");
  const [type, setType] = useState<DiscountType>("percentage");
  const [value, setValue] = useState("");

  useEffect(() => {
    if (!line) return;
    setPrice(String(line.pricePerUnit));
    setType(line.lineDiscountValue > 0 ? line.lineDiscountType : "percentage");
    setValue(line.lineDiscountValue > 0 ? String(line.lineDiscountValue) : "");
  }, [line]);

  if (!line) return null;
  const unit = canEditPrice ? toNum(price) : line.pricePerUnit;
  const priceErr =
    canEditPrice && (!price.trim() || !Number.isFinite(unit) || unit <= 0)
      ? t("mobile.pos.discount.priceInvalid")
      : null;
  const gross = (Number.isFinite(unit) ? unit : 0) * line.quantity;
  const discErr = discountError(type, value, gross);
  const discVal = value.trim() && !discErr ? toNum(value) : 0;
  const discAmt = calcLineDiscount(line.quantity, Number.isFinite(unit) ? unit : 0, type, discVal);
  const catalog = line.catalogPrice ?? line.pricePerUnit;

  return (
    <Sheet
      visible
      onClose={onClose}
      title={t("mobile.pos.discount.lineTitle")}
      subtitle={`${line.name} · ${t("mobile.pos.discount.catalogPrice", { price: money(catalog) })}`}
      testID="pos-line-sheet"
      primaryAction={{
        label: t("app.common.save"),
        disabled: !!priceErr || !!discErr,
        onPress: () => {
          onSave({ pricePerUnit: unit, lineDiscountType: type, lineDiscountValue: discVal });
          onClose();
        },
        testID: "pos-line-save",
      }}
      secondaryAction={{ label: t("app.common.cancel"), onPress: onClose }}
    >
      <View style={styles.body}>
        {canEditPrice ? (
          <Field
            label={t("mobile.pos.discount.unitPrice")}
            value={price}
            onChangeText={(v) => setPrice(sanitizeNumberField(v, { kind: "money" }))}
            keyboardType="decimal-pad"
            maxLength={NUMBER_TEXT_MAX}
            adornment={t("mobile.pos.discount.egp")}
            ltr
            error={priceErr}
            testID="pos-line-price"
          />
        ) : (
          <Text style={styles.hint}>{t("mobile.pos.discount.priceLocked")}</Text>
        )}

        <Text style={styles.label}>{t("mobile.pos.discount.lineDiscount")}</Text>
        <TypeChips value={type} onChange={setType} testID="pos-line-disc" />
        <Field
          label={type === "percentage" ? t("mobile.pos.discount.percentValue") : t("mobile.pos.discount.amountValue")}
          value={value}
          onChangeText={(v) => setValue(sanitizeNumberField(v, { kind: "money" }))}
          keyboardType="decimal-pad"
          maxLength={NUMBER_TEXT_MAX}
          adornment={type === "percentage" ? "%" : t("mobile.pos.discount.egp")}
          placeholder="0"
          ltr
          error={discErr}
          testID="pos-line-disc-value"
        />
        {type === "percentage" ? (
          <View style={styles.quick}>
            {[5, 10, 15, 20].map((p) => (
              <Chip key={p} label={`${p}%`} active={toNum(value) === p} onPress={() => setValue(String(p))} />
            ))}
          </View>
        ) : null}

        <View style={styles.preview}>
          <Row label={`${line.quantity} × ${money(Number.isFinite(unit) ? unit : 0)}`} value={money(gross)} />
          {discAmt > 0 ? <Row label={t("mobile.pos.discount.lineDiscount")} value={`- ${money(discAmt)}`} good /> : null}
          <Row label={t("mobile.pos.discount.lineTotal")} value={money(Math.max(0, gross - discAmt))} strong />
        </View>
      </View>
    </Sheet>
  );
}

// --------------------------------------------------------------- order sheet

export function OrderDiscountSheet({
  visible,
  base,
  initialType,
  initialValue,
  onClose,
  onApply,
}: {
  visible: boolean;
  /** Cart total after line discounts — what the order discount applies to. */
  base: number;
  initialType: DiscountType;
  initialValue: number;
  onClose: () => void;
  onApply: (type: DiscountType, value: number) => void;
}) {
  const [type, setType] = useState<DiscountType>(initialType);
  const [value, setValue] = useState("");

  useEffect(() => {
    if (!visible) return;
    setType(initialValue > 0 ? initialType : "fixed");
    setValue(initialValue > 0 ? String(initialValue) : "");
  }, [visible, initialType, initialValue]);

  const err = discountError(type, value, base);
  const v = value.trim() && !err ? toNum(value) : 0;
  const disc = type === "percentage" ? Math.round(base * v) / 100 : v;
  const quick = type === "percentage" ? [5, 10, 15] : [50, 100, 200].filter((n) => n < base);

  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title={t("app.sales.form.totals.orderDiscount")}
      subtitle={t("mobile.pos.discount.afterLines", { total: money(base) })}
      testID="pos-order-sheet"
      primaryAction={{
        label: t("mobile.pos.discount.apply"),
        disabled: !!err,
        onPress: () => {
          onApply(type, v);
          onClose();
        },
        testID: "pos-order-apply",
      }}
      secondaryAction={
        initialValue > 0
          ? {
              label: t("mobile.pos.discount.remove"),
              onPress: () => {
                onApply("fixed", 0);
                onClose();
              },
            }
          : { label: t("app.common.cancel"), onPress: onClose }
      }
    >
      <View style={styles.body}>
        <TypeChips value={type} onChange={setType} testID="pos-order-disc" />
        <Field
          label={type === "percentage" ? t("mobile.pos.discount.percentValue") : t("mobile.pos.discount.amountValue")}
          value={value}
          onChangeText={(x) => setValue(sanitizeNumberField(x, { kind: "money" }))}
          keyboardType="decimal-pad"
          maxLength={NUMBER_TEXT_MAX}
          adornment={type === "percentage" ? "%" : t("mobile.pos.discount.egp")}
          placeholder="0"
          ltr
          error={err}
          testID="pos-order-value"
        />
        <View style={styles.quick}>
          {quick.map((n) => (
            <Chip
              key={n}
              label={type === "percentage" ? `${n}%` : money(n)}
              active={toNum(value) === n}
              onPress={() => setValue(String(n))}
            />
          ))}
        </View>
        <View style={styles.preview}>
          {disc > 0 ? <Row label={t("app.sales.form.totals.orderDiscount")} value={`- ${money(disc)}`} good /> : null}
          <Row label={t("app.sales.form.totals.total")} value={money(Math.max(0, base - disc))} strong />
        </View>
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: spacing.md },
  flex: { flex: 1 },
  chips: { flexDirection: "row", gap: spacing.sm },
  quick: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  label: { ...RTL_TEXT, fontFamily: fonts.medium, fontSize: 14, color: colors.text },
  hint: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 13, color: colors.textSecondary },
  preview: { backgroundColor: colors.neutralTint, borderRadius: radius.md, padding: spacing.md, gap: 6 },
  row: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: spacing.md },
  rowLabel: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 13, color: colors.textSecondary },
  rowValue: { fontFamily: fonts.medium, fontSize: 13, color: colors.text, fontVariant: ["tabular-nums"] },
  rowStrong: { fontFamily: fonts.bold, fontSize: 15, color: colors.text },
  good: { color: colors.successStrong },
});
