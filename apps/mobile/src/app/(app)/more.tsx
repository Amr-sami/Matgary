import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { ArrowCounterClockwiseIcon as ArrowCounterClockwise } from "phosphor-react-native/src/icons/ArrowCounterClockwise";
import { CalendarBlankIcon as CalendarBlank } from "phosphor-react-native/src/icons/CalendarBlank";
import { ClipboardTextIcon as ClipboardText } from "phosphor-react-native/src/icons/ClipboardText";
import { ClockCounterClockwiseIcon as ClockCounterClockwise } from "phosphor-react-native/src/icons/ClockCounterClockwise";
import { CloudArrowUpIcon as CloudArrowUp } from "phosphor-react-native/src/icons/CloudArrowUp";
import { CompassIcon as Compass } from "phosphor-react-native/src/icons/Compass";
import { CreditCardIcon as CreditCard } from "phosphor-react-native/src/icons/CreditCard";
import { GearIcon as Gear } from "phosphor-react-native/src/icons/Gear";
import { UserMinusIcon as UserMinus } from "phosphor-react-native/src/icons/UserMinus";
import { HeadsetIcon as Headset } from "phosphor-react-native/src/icons/Headset";
import { HandCoinsIcon as HandCoins } from "phosphor-react-native/src/icons/HandCoins";
import { ListChecksIcon as ListChecks } from "phosphor-react-native/src/icons/ListChecks";
import { MapPinAreaIcon as MapPinArea } from "phosphor-react-native/src/icons/MapPinArea";
import { SignOutIcon as SignOut } from "phosphor-react-native/src/icons/SignOut";
import { StorefrontIcon as Storefront } from "phosphor-react-native/src/icons/Storefront";
import { TruckIcon as Truck } from "phosphor-react-native/src/icons/Truck";
import { UsersIcon as Users } from "phosphor-react-native/src/icons/Users";
import { UsersThreeIcon as UsersThree } from "phosphor-react-native/src/icons/UsersThree";
import { WalletIcon as Wallet } from "phosphor-react-native/src/icons/Wallet";
import { WhatsappLogoIcon as WhatsappLogo } from "phosphor-react-native/src/icons/WhatsappLogo";
import { SquaresFourIcon as SquaresFour } from "phosphor-react-native/src/icons/SquaresFour";

import { Screen } from "@/components/layout/Screen";
import { ChevronForward } from "@/components/ui/Chevron";
import { Card } from "@/components/ui/Card";
import { useSession } from "@/stores/session";
import { useGuide } from "@/stores/guide";
import { RTL_TEXT } from "@/theme/rtl";
import { colors, fonts, radius, spacing } from "@/theme/tokens";
import { t } from "@/i18n";

/**
 * Port of states/more-sheet.png — the secondary destinations the six-tab bar
 * cannot hold, plus the account block.
 *
 * Same seven entries and the same permission rules as the web's moreItems,
 * including its two exceptions: tasks needs only a session, and team is shown
 * for ANY of manage_team / request_leave / manage_leave, so a staff member who
 * can only request leave still reaches it.
 */
const ITEMS = () =>
  ([
  { route: "/tasks", label: t("app.shell.secondary.tasks"), icon: ListChecks, requires: "view_dashboard" },
  { route: "/attendance", label: t("mobile.attendance.title"), icon: MapPinArea, requires: null },
  { route: "/sync", label: t("mobile.sync.title"), icon: CloudArrowUp, requires: "record_sales" },
  // Notifications row removed (owner's call, 2026-11-01): already reachable
  // from the bell icon on the home header, so a second entry here was noise.
  // Route itself is kept routable so push-tap deep links still land.
  { route: "/customers", label: t("app.shell.secondary.customers"), icon: Users, requires: "view_customers" },
  // Categories moved out of Settings (owner's call, 2026-12-15): it is daily
  // catalogue work, next to customers and suppliers, not a store setting.
  // Same screen and route; `from=more` makes its back link return here.
  { route: "/settings/categories?from=more", label: t("mobile.settings.categories"), icon: SquaresFour, requires: "view_inventory" },
  { route: "/collections", label: t("app.collections.inbox.title"), icon: HandCoins, requires: "view_collections" },
  { route: "/expenses", label: t("app.shell.secondary.expenses"), icon: Wallet, requires: "view_expenses" },
  // Financial Management (Slice 2b). Owners + members with view_financials
  // see this entry. The screens read the same /api/financials/* endpoints
  // the web uses — single source of truth.
  { route: "/financials", label: t("app.financials.title"), icon: Wallet, requires: "view_financials" },
  { route: "/suppliers", label: t("app.shell.secondary.suppliers"), icon: Truck, requires: "view_suppliers" },
  { route: "/returns", label: t("app.shell.secondary.returns"), icon: ArrowCounterClockwise, requires: "view_returns" },
  { route: "/inventory-count", label: t("mobile.inventoryCount.title"), icon: ClipboardText, requires: "view_inventory_counts" },
  { route: "/team", label: t("app.shell.secondary.team"), icon: UsersThree, requires: "manage_team" },
  { route: "/activity", label: t("app.shell.secondary.activity"), icon: ClockCounterClockwise, requires: "view_activity_log" },
  { route: "/leave", label: t("mobile.leave.title"), icon: CalendarBlank, requires: "request_leave" },
  { route: "/whatsapp", label: t("app.whatsappInbox.title"), icon: WhatsappLogo, requires: "manage_whatsapp" },
  { route: "/settings", label: t("app.shell.secondary.settings"), icon: Gear, requires: "view_settings" },
  { route: "/billing", label: t("app.billing.title"), icon: CreditCard, requires: null },
  { route: "/support", label: t("mobile.support.title"), icon: Headset, requires: null },
  // App Store 5.1.1(v): members who can't open Settings still need an in-app
  // way to delete their own account (Settings has the same entry).
  { route: "/settings/delete-account", label: t("mobile.deleteAccount.title"), icon: UserMinus, requires: null },
] as const);

export default function MoreScreen() {
  const router = useRouter();
  const me = useSession((s) => s.me);
  const signOut = useSession((s) => s.signOut);
  const allowed = new Set(me?.permissions ?? []);
  // The onboarding wizard is a soft gate (web: OnboardingReminder banner,
  // never a redirect) and /onboarding is otherwise only reached from signup.
  // Until the tenant's Finish/Skip has run this row is the way back to it —
  // after a kill, a lost connection, or a step-2 tip that left the wizard.
  // Strict `=== false`: an older server omits the flag, and then there is
  // nothing to finish. Same audience as the web banner: any member.
  const showFinishSetup = me?.onboardingComplete === false;

  const visible = ITEMS().filter((i) => {
    // WhatsApp inbox is off until it ships — hidden, not shown as "coming
    // soon": App Store 2.1 rejects placeholder / disabled features.
    if (i.route === "/whatsapp") return false;
    if (i.route === "/tasks") return Boolean(me);
    // Levels: only the admin level (manage_team) manages the team; everyone
    // else reaches their own leave requests through the /leave row.
    if (i.route === "/team") return Boolean(me?.isOwner) || allowed.has("manage_team");
    if (i.route === "/leave") return allowed.has("request_leave") || allowed.has("manage_leave");
    // Billing is owner-only on the web (app.billing.ownerOnly).
    if (i.route === "/billing") return Boolean(me?.isOwner);
    if (i.route === "/settings/delete-account") return !(Boolean(me?.isOwner) || allowed.has("view_settings"));
    // Digital collections inbox (doc 15 spec 08 §4.12): the branch has the
    // feature on AND the member may view collections (owners always may).
    if (i.route === "/collections")
      return Boolean(me?.features?.collections) && (Boolean(me?.isOwner) || allowed.has("view_collections"));
    // `requires: null` = any signed-in member (attendance, notifications).
    return i.requires === null ? Boolean(me) : allowed.has(i.requires);
  });

  return (
    <Screen title={t("app.shell.more")}>
      <Card>
        <Text style={styles.account}>{me?.user.name ?? me?.user.email}</Text>
        <Text style={styles.accountMeta}>
          {me?.tenant.name} · {me?.branch.name}
        </Text>
      </Card>

      {showFinishSetup && (
        <Pressable
          style={[styles.row, styles.setup]}
          accessibilityRole="button"
          onPress={() => router.push("/onboarding" as never)}
        >
          <Storefront size={22} color={colors.accent} weight="fill" />
          <Text style={styles.rowLabel}>{t("auth.onboarding.reminder.cta")}</Text>
          <ChevronForward size={16} color={colors.accent} />
        </Pressable>
      )}

      <View style={styles.list}>
        {visible.map((item) => {
          const Icon = item.icon;
          // WhatsApp is wired end-to-end but turned off by the owner for now
          // (2026-10-31). Row stays visible so the capability is discoverable,
          // but tap is disabled and a "soon" pill replaces the chevron.
          const comingSoon = item.route === "/whatsapp";
          return (
            <Pressable
              key={item.route}
              style={[styles.row, comingSoon && styles.rowDisabled]}
              accessibilityRole="button"
              accessibilityState={{ disabled: comingSoon }}
              disabled={comingSoon}
              onPress={() => router.push(item.route as never)}
              testID={`more-row-${item.route.slice(1)}`}
            >
              <Icon size={22} color={comingSoon ? colors.textSecondary : colors.accent} />
              <Text style={[styles.rowLabel, comingSoon && styles.rowLabelDisabled]}>{item.label}</Text>
              {comingSoon ? (
                <View style={styles.soonPill}>
                  <Text style={styles.soonPillText}>{t("mobile.common.comingSoon")}</Text>
                </View>
              ) : (
                /* not Right: under RTL "forward" points left. */
                <ChevronForward size={16} color={colors.textSecondary} />
              )}
            </Pressable>
          );
        })}
      </View>

      {/* Replays the first-visit icon guide on Home (components/guide). */}
      <Pressable
        style={styles.row}
        accessibilityRole="button"
        testID="more-replay-guide"
        onPress={() => {
          useGuide.getState().open();
          router.navigate("/");
        }}
      >
        <Compass size={22} color={colors.accent} />
        <Text style={styles.rowLabel}>{t("mobile.guide.replay")}</Text>
        <ChevronForward size={16} color={colors.textSecondary} />
      </Pressable>

      <Pressable
        style={[styles.row, styles.signOut]}
        accessibilityRole="button"
        testID="more-sign-out"
        onPress={() => void signOut()}
      >
        <SignOut size={22} color={colors.danger} />
        <Text style={[styles.rowLabel, styles.signOutLabel]}>{t("app.shell.userMenu.signOut")}</Text>
      </Pressable>
    </Screen>
  );
}

const styles = StyleSheet.create({
  account: { fontFamily: fonts.bold, fontSize: 18, color: colors.text, ...RTL_TEXT },
  accountMeta: {
    fontFamily: fonts.regular,
    fontSize: 14,
    color: colors.textSecondary,
    marginTop: 2,
    ...RTL_TEXT,
  },
  list: { gap: spacing.sm },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    minHeight: 56,
    paddingHorizontal: spacing.lg,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  rowLabel: { flex: 1, fontFamily: fonts.medium, fontSize: 16, color: colors.text, ...RTL_TEXT },
  rowDisabled: { opacity: 0.55 },
  rowLabelDisabled: { color: colors.textSecondary },
  soonPill: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radius.full,
    backgroundColor: colors.neutralTint,
    borderWidth: 1,
    borderColor: colors.border,
  },
  soonPillText: {
    fontFamily: fonts.semibold,
    fontSize: 11,
    color: colors.textSecondary,
    ...RTL_TEXT,
  },
  setup: { borderColor: colors.accent, backgroundColor: colors.accentLight },
  signOut: { marginTop: spacing.lg, borderColor: colors.dangerLight },
  signOutLabel: { color: colors.danger, flex: 1 },
});
