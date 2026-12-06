import { Pressable, StyleSheet, Text, View } from "react-native";

import { t } from "@/i18n";
import { BOLD_RADIUS } from "@/components/auth/Bold";
import { RTL_TEXT } from "@/theme/rtl";
import { colors, fonts, spacing } from "@/theme/tokens";

/**
 * Mirrors apps/web/lib/permissions.ts PERMISSION_GROUPS + the i18n group keys
 * in usePermissionCopy.ts. Add new permissions here AND in the web catalog;
 * the server is the authority (POST /api/team zod uses ALL_PERMISSIONS), so a
 * drift here only hides the toggle — it never changes effective access.
 *
 * Exported so screens can show a permission count alongside the picker.
 */
export const PERMISSION_GROUPS = (): { title: string; permissions: string[] }[] => [
  {
    title: t("app.permissions.groups.pages"),
    permissions: [
      "view_dashboard",
      "view_inventory",
      "view_sales",
      "view_customers",
      "view_expenses",
      "view_returns",
      "view_insights",
      "view_settings",
      "view_suppliers",
      "view_purchases",
    ],
  },
  {
    title: t("app.permissions.groups.edit"),
    permissions: [
      "manage_inventory",
      "record_sales",
      "modify_sales",
      "manage_returns",
      "manage_expenses",
      "manage_catalog",
      "manage_whatsapp",
    ],
  },
  {
    title: t("app.permissions.groups.suppliersPurchases"),
    permissions: ["manage_suppliers", "manage_purchases"],
  },
  {
    title: t("app.permissions.groups.inventoryCounts"),
    permissions: ["view_inventory_counts", "manage_inventory_counts"],
  },
  {
    title: t("app.permissions.groups.tasksLeaves"),
    permissions: ["manage_tasks", "request_leave", "manage_leave"],
  },
  { title: t("app.permissions.groups.audit"), permissions: ["view_activity_log"] },
  { title: t("app.permissions.groups.attendance"), permissions: ["attendance_self_manual"] },
  { title: t("app.digestSettings.title"), permissions: ["manage_digest_settings"] },
  {
    title: t("app.permissions.groups.notifications"),
    permissions: ["receive_all_alerts"],
  },
  {
    title: t("app.permissions.groups.collections"),
    permissions: ["view_collections", "confirm_collections", "manage_collection_accounts"],
  },
  {
    // Owner-granted exceptions: never part of a level preset (server: OWNER_GRANTED_PERMISSIONS).
    title: t("app.permissions.groups.ownerExceptions"),
    permissions: ["view_cost", "override_price", "backdate_sales", "oversell"],
  },
];

export function permissionLabel(p: string): string {
  const label = t(`app.permissions.labels.${p}`);
  // t() echoes the path for a missing key — fall back to the raw permission.
  return label.startsWith("app.permissions.labels.") ? p : label;
}

/**
 * Staff levels — mirror of apps/web/lib/permissions.ts LEVEL_PERMISSIONS
 * (the server is the authority). The owner picks one of three levels; each
 * holds everything of the level below it, so every level sees one fixed app.
 */
export type StaffLevel = "cashier" | "supervisor" | "admin";
const LEVELS: StaffLevel[] = ["cashier", "supervisor", "admin"];
const CASHIER = [
  "view_dashboard", "view_inventory", "view_sales", "view_customers",
  "record_sales", "request_leave", "attendance_self_manual",
];
const SUPERVISOR = [
  ...CASHIER,
  "modify_sales", "view_returns", "manage_returns", "manage_inventory", "manage_catalog",
  "view_inventory_counts", "manage_inventory_counts", "view_suppliers", "manage_suppliers",
  "view_purchases", "manage_purchases", "view_expenses", "manage_expenses",
  "view_collections", "confirm_collections", "view_insights", "manage_tasks",
];
const ADMIN = [
  ...SUPERVISOR,
  "view_settings", "manage_whatsapp", "manage_team", "manage_payroll", "manage_leave",
  "view_activity_log", "manage_digest_settings", "manage_collection_accounts", "receive_all_alerts",
  "view_financials", "view_profit", "manage_expense_categories", "manage_recurring_expenses",
  "manage_money_movements", "use_ai_agent",
];
export const LEVEL_PERMISSIONS: Record<StaffLevel, string[]> = {
  cashier: CASHIER,
  supervisor: SUPERVISOR,
  admin: ADMIN,
};

/** The level whose set matches exactly, or null for an older custom set. */
export function levelOf(permissions: readonly string[]): StaffLevel | null {
  const have = new Set(permissions);
  for (const level of [...LEVELS].reverse()) {
    const want = LEVEL_PERMISSIONS[level];
    if (want.length === have.size && want.every((p) => have.has(p))) return level;
  }
  return null;
}

export interface PermissionPickerProps {
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  testID?: string;
}

/** Three level rows (same radio rows as the subscription screen). */
export function PermissionPicker({ value, onChange, disabled, testID }: PermissionPickerProps) {
  const current = levelOf(value);
  return (
    <View testID={testID} style={styles.list} accessibilityRole="radiogroup">
      {current === null && value.length > 0 ? (
        <Text style={styles.custom}>{t("mobile.team.levels.custom")}</Text>
      ) : null}
      {LEVELS.map((level) => {
        const selected = current === level;
        return (
          <Pressable
            key={level}
            onPress={() => onChange([...LEVEL_PERMISSIONS[level]])}
            disabled={disabled}
            accessibilityRole="radio"
            accessibilityState={{ selected, disabled }}
            testID={testID ? `${testID}-${level}` : undefined}
            style={[styles.row, selected && styles.rowSelected, disabled && styles.rowDisabled]}
          >
            <View style={[styles.radio, selected && styles.radioOn]}>
              {selected ? <View style={styles.radioDot} /> : null}
            </View>
            <View style={styles.rowBody}>
              <Text style={styles.rowName}>{t(`mobile.team.levels.${level}.title`)}</Text>
              <Text style={styles.rowLine}>{t(`mobile.team.levels.${level}.body`)}</Text>
            </View>
          </Pressable>
        );
      })}
      <Text style={styles.note}>{t("mobile.team.levels.note")}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: 8, marginTop: spacing.xs },
  custom: { ...RTL_TEXT, fontFamily: fonts.medium, fontSize: 13, lineHeight: 20, color: colors.warningStrong },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: BOLD_RADIUS,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  rowSelected: { borderWidth: 2, borderColor: colors.accent, paddingHorizontal: 11, paddingVertical: 9 },
  rowDisabled: { opacity: 0.6 },
  radio: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  radioOn: { borderColor: colors.accent },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.accent },
  rowBody: { flex: 1, minWidth: 0 },
  rowName: { ...RTL_TEXT, fontFamily: fonts.extrabold, fontSize: 16, lineHeight: 26, color: colors.text },
  rowLine: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 12, lineHeight: 19, color: colors.textSecondary },
  note: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 12, lineHeight: 19, color: colors.textSecondary, marginTop: 2 },
});
