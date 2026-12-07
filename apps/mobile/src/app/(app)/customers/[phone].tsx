import { useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarBlankIcon as CalendarBlank } from "phosphor-react-native/src/icons/CalendarBlank";
import { CheckCircleIcon as CheckCircle } from "phosphor-react-native/src/icons/CheckCircle";
import { CoinsIcon as Coins } from "phosphor-react-native/src/icons/Coins";
import { FileTextIcon as FileText } from "phosphor-react-native/src/icons/FileText";
import { PhoneIcon as Phone } from "phosphor-react-native/src/icons/Phone";
import { ReceiptIcon as Receipt } from "phosphor-react-native/src/icons/Receipt";
import { ShoppingCartIcon as ShoppingCart } from "phosphor-react-native/src/icons/ShoppingCart";
import { StarIcon as Star } from "phosphor-react-native/src/icons/Star";
import { WalletIcon as Wallet } from "phosphor-react-native/src/icons/Wallet";
import { ApiError, catalog, type collections as collectionsApi } from "@matgary/api-client";

import { api } from "@/api/client";
import {
  accountsForMethod,
  cleanLast4Input,
  collectionOptionsFromCart,
  defaultAccountFor,
  isDigitalMethod,
  validateTransfer,
} from "@/collections/checkout";
import {
  invalidateCollections,
  newIdempotencyKey,
  useCollectionAccess,
  useCollectionAccounts,
  useCollectionSettings,
  useCollectionsFeatures,
  type AccountsState,
} from "@/collections/queries";
import { AccountPicker } from "@/components/collections/AccountPicker";
import { CollectionBadge } from "@/components/collections/CollectionBadge";
import { Screen } from "@/components/layout/Screen";
import { ChevronBack } from "@/components/ui/Chevron";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field } from "@/components/ui/Field";
import { Segmented } from "@/components/ui/Segmented";
import { Sheet } from "@/components/ui/Sheet";
import {
  shareCustomerStatement,
  StatementShareUnavailableError,
} from "@/customer-statement/share";
import {
  STATEMENT_BUILD_TIMEOUT_MS,
  isForCustomer,
  statementBusyFor,
  withTimeout,
} from "@/customer-statement/flow";
import { loadReceiptSettings } from "@/receipt/share";
import { money, shortDate } from "@/lib/format";
import { customerPhoneParam } from "@/lib/customer-phone";
import { errorText } from "@/lib/errors";
import { useSession } from "@/stores/session";
import { RTL_TEXT } from "@/theme/rtl";
import { colors, elevation, fonts, radius, spacing } from "@/theme/tokens";
import {
  SkeletonDetailHeader,
  SkeletonListRow,
  SkeletonText,
} from "@/components/ui/skeleton";
import { t } from "@/i18n";
import { SETTLE_AMOUNT } from "@/lib/field-rules";
import { NUMBER_TEXT_MAX, numberFieldError, parseNumberField, sanitizeNumberField } from "@/lib/number-field";
import { useSingleFlight } from "@/hooks/useSingleFlight";

/**
 * Doc 02 §1.1 row 6 — RECOMPOSE: ledger + wallet + tap-to-settle per invoice
 * + mark-all-paid. The three parallel fetches (ledger, wallet, payments) stay
 * as-is, each its own query so a wallet hiccup never blanks the ledger.
 *
 * Writes go through the web's own handlers — `POST /api/sales/settle` with
 * one `invoiceIds` entry (the InvoiceSettleModal contract) and
 * `POST …/mark-all-paid` (modify_sales). Both invalidate the ledger, the
 * payment log, the wallet and the customers list, so the receivables ranking
 * on the previous screen is right the moment the user goes back.
 */

type LedgerInvoice = catalog.CustomerLedgerInvoice;
type PaymentEvent = catalog.CustomerPaymentEvent;
type Method = catalog.SettlementMethod;

// One namespace for payment names across POS, dashboard, history and detail.
const METHOD_LABELS = (): Record<string, string> => ({
  cash: t("app.activityLabels.paymentMethods.cash"),
  instapay: t("app.activityLabels.paymentMethods.instapay"),
  wallet: t("app.activityLabels.paymentMethods.wallet"),
  card: t("app.activityLabels.paymentMethods.card"),
});

/** `wallet` only while digital collections are on for the branch (doc 15 spec 08 §4.10). */
const METHODS = (collectionsOn: boolean): { key: Method; label: string; testID: string }[] =>
  (collectionsOn ? (["cash", "instapay", "wallet", "card"] as const) : (["cash", "instapay", "card"] as const)).map(
    (key) => ({ key, label: METHOD_LABELS()[key] ?? key, testID: `settle-method-${key}` }),
  );

/** What the settle sheet adds for a digital payment (settle body additions, 03 §B.17). */
type SettleExtras = Pick<catalog.SettleCustomerInput, "collectionAccountId" | "payerPhoneLast4" | "payerReference">;

/** Arabic counts 1 / 2 / 3–10 / 11+ differently; the dictionary carries One/Two/Few beside the default. */
function countForm(n: number): string {
  return n === 1 ? "One" : n === 2 ? "Two" : n >= 3 && n <= 10 ? "Few" : "";
}

/** app.customers.settle.errors.* — the server's error codes, or GENERIC. */
function settleErrorMessage(error: unknown): string {
  // http.ts lifts the server's `{ error }` string into ApiError.code.
  const code = error instanceof ApiError ? (error.code ?? "") : "";
  const known = ["INVALID_PHONE", "INVALID_AMOUNT", "INVALID_METHOD", "NOTHING_TO_SETTLE"];
  return t(`app.customers.settle.errors.${known.includes(code) ? code : "GENERIC"}`);
}

function daysSince(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return null;
  return Math.max(0, Math.floor((Date.now() - ms) / 86_400_000));
}

export default function CustomerDetailScreen() {
  const router = useRouter();
  const qc = useQueryClient();
  const params = useLocalSearchParams<{ phone: string | string[] }>();
  // Decoded to a stable value, then E.164 — the in-app push, a custom-scheme
  // deep link (`%2B…`, or double-encoded) and a "+" mangled into a space all
  // resolve to the same key. See lib/customer-phone.ts.
  const phone = customerPhoneParam(params.phone);

  const isOwner = useSession((s) => s.me?.isOwner ?? false);
  const permissions = useSession((s) => s.me?.permissions);
  const canModifySales = isOwner || Boolean(permissions?.includes("modify_sales"));
  // Digital collections (doc 15 spec 08 §4.10): settle by InstaPay / wallet
  // books a pending `settlement` collection the owner confirms.
  const collectionsOn = useCollectionsFeatures().collections;
  const collectionAccess = useCollectionAccess();
  const accountsQ = useCollectionAccounts();
  const settingsQ = useCollectionSettings();

  const ledgerQ = useQuery({
    queryKey: ["customer-ledger", phone],
    enabled: phone.length > 0,
    queryFn: async () => {
      try {
        return await catalog.getCustomerLedger(api, phone);
      } catch (error) {
        // 404 is not a failure here: it is "this customer has no invoices in
        // the active branch", which is its own designed state.
        if (error instanceof ApiError && error.kind === "notFound") return null;
        throw error;
      }
    },
  });

  const walletQ = useQuery({
    queryKey: ["customer-wallet", phone],
    enabled: phone.length > 0 && Boolean(ledgerQ.data),
    queryFn: () => catalog.getCustomerWallet(api, phone),
  });

  const paymentsQ = useQuery({
    queryKey: ["customer-payments", phone],
    enabled: phone.length > 0 && Boolean(ledgerQ.data),
    queryFn: () => catalog.listCustomerPayments(api, phone),
  });

  /**
   * Bucket the flat payment list by invoice so each invoice card renders its
   * own timeline without filtering the whole array on every row.
   */
  const paymentsByInvoice = useMemo(() => {
    const map = new Map<string, PaymentEvent[]>();
    for (const p of paymentsQ.data ?? []) {
      const key = p.invoiceId ?? p.saleId;
      const bucket = map.get(key);
      if (bucket) bucket.push(p);
      else map.set(key, [p]);
    }
    return map;
  }, [paymentsQ.data]);

  /** Everything a settlement changes — including the list's ranking. */
  const invalidateAll = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ["customer-ledger", phone] }),
      qc.invalidateQueries({ queryKey: ["customer-payments", phone] }),
      qc.invalidateQueries({ queryKey: ["customer-wallet", phone] }),
      qc.invalidateQueries({ queryKey: ["customers"] }),
    ]);

  const [notice, setNotice] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(id);
  }, [notice]);

  const [settleTarget, setSettleTarget] = useState<LedgerInvoice | null>(null);

  const once = useSingleFlight();
  const settle = useMutation({
    mutationFn: (input: { invoice: LedgerInvoice; amount: number; method: Method; extras: SettleExtras; key: string }) =>
      catalog.settleCustomer(
        api,
        {
          customerPhone: phone,
          amount: input.amount,
          method: input.method,
          invoiceIds: [input.invoice.invoiceId],
          ...input.extras,
        },
        // Minted when the sheet opened (code-mobile §15.6): a lost response
        // or a double tap replays instead of settling twice.
        input.key,
      ),
    onSuccess: async (result, input) => {
      setSettleTarget(null);
      setNotice({
        kind: "success",
        text:
          collectionsOn && isDigitalMethod(input.method)
            ? t("app.collections.pos.settlePending", { amount: money(result.appliedAmount) })
            : t("mobile.customers.settleDone", { amount: money(result.appliedAmount) }),
      });
      await invalidateAll();
      if (result.collectionId) await invalidateCollections(qc);
    },
  });

  const markAll = useMutation({
    mutationFn: () => catalog.markCustomerAllPaid(api, phone),
    onSuccess: async (result) => {
      setMarkAllOpen(false);
      setNotice({
        kind: "success",
        text: t("mobile.customers.markAllDone", { n: result.markedCount, amount: money(result.markedTotal) }),
      });
      await invalidateAll();
    },
    onError: () => setNotice({ kind: "error", text: t("mobile.customers.updateFailed") }),
  });

  // Partial-pay sheet: the owner's complaint was that only "Mark all paid"
  // was discoverable. Per-invoice tap-to-settle existed but got hidden by
  // the "legacy" check (sales without an INV- id are rejected one-by-one).
  // This button sits next to Mark-all-paid and submits to /api/sales/settle
  // WITHOUT invoiceIds — the server then allocates oldest-first against
  // the whole ledger (settleCustomerPayment default behaviour). No backend
  // change required.
  const [partialOpen, setPartialOpen] = useState(false);
  const [partialAmount, setPartialAmount] = useState("");
  const [partialMethod, setPartialMethod] = useState<Method>("cash");
  const partialKeyRef = useRef<string | null>(null);
  const openPartial = () => {
    setPartialAmount("");
    setPartialMethod("cash");
    partialKeyRef.current = newIdempotencyKey();
    setPartialOpen(true);
  };
  const closePartial = () => {
    setPartialOpen(false);
    partialKeyRef.current = null;
  };

  const partialPay = useMutation({
    mutationFn: (input: { amount: number; method: Method; key: string }) =>
      catalog.settleCustomer(
        api,
        { customerPhone: phone, amount: input.amount, method: input.method },
        input.key,
      ),
    onSuccess: async (result) => {
      closePartial();
      setNotice({
        kind: "success",
        text: t("mobile.customers.settleDone", { amount: money(result.appliedAmount) }),
      });
      await invalidateAll();
      if (result.collectionId) await invalidateCollections(qc);
    },
    onError: (e) => setNotice({ kind: "error", text: settleErrorMessage(e) }),
  });


  const refresh = () => {
    void ledgerQ.refetch();
    void walletQ.refetch();
    void paymentsQ.refetch();
  };

  const ledger = ledgerQ.data?.data ?? null;
  const branchName = ledgerQ.data?.branchName ?? "";
  const hasDebt = (ledger?.outstandingBalance ?? 0) > 0;

  // "كشف حساب العميل" — resolve shop settings (same path receipts use so the
  // header, phone and branch match whatever is printing today) and hand the
  // ledger + payments the UI is currently showing to the PDF builder.
  //
  // The job is tied to the phone it was started for (customer-statement/
  // flow.ts): expo-router reuses this screen when only [phone] changes, and a
  // job left running for customer A used to spin customer B's button too.
  const phoneRef = useRef(phone);
  const shareStatement = useMutation({
    // The PDF is built on the device from data already on screen. Under the
    // default "online" mode a mutation started while the app thinks it is
    // offline is PAUSED — isPending stays true and the spinner never stops.
    networkMode: "always",
    mutationFn: async (forPhone: string) => {
      // `ledger` is the query keyed on the current phone; a tap is always for it.
      if (!ledger || forPhone !== phoneRef.current) throw new Error("NO_LEDGER");
      const { settings } = await withTimeout(loadReceiptSettings(qc), STATEMENT_BUILD_TIMEOUT_MS);
      await shareCustomerStatement({
        shopName: settings.shopName || null,
        shopPhone: settings.shopPhone || null,
        branchName: branchName || null,
        customer: {
          name: ledger.customerName,
          phone: ledger.customerPhone,
        },
        ledger,
        payments: paymentsQ.data ?? [],
      });
    },
    onError: (e, forPhone) => {
      if (!isForCustomer(forPhone, phoneRef.current)) return;
      setNotice({
        kind: "error",
        text:
          e instanceof StatementShareUnavailableError
            ? t("mobile.customers.statementUnavailable")
            : errorText(e, t("mobile.customers.statementFailed")),
      });
    },
  });
  const statementBusy = statementBusyFor(shareStatement, phone);
  const resetStatement = shareStatement.reset;
  useEffect(() => {
    phoneRef.current = phone;
    resetStatement();
  }, [phone, resetStatement]);

  // Partial-pay derived values — depend on `ledger`, so computed here.
  // Shared parser: the old [^\d.] strip turned Arabic digits into 0.
  const partialR = parseNumberField(partialAmount, SETTLE_AMOUNT);
  const partialTyped = partialR.ok ? (partialR.value ?? 0) : 0;
  const partialMax = ledger?.outstandingBalance ?? 0;
  const partialResolved = Math.max(0, Math.min(partialTyped, partialMax));
  const partialOverpay = partialTyped > partialMax && partialMax > 0;
  const submitPartial = () => {
    if (!partialKeyRef.current || partialResolved <= 0) return;
    const key = partialKeyRef.current;
    void once(() => partialPay.mutateAsync({ amount: partialResolved, method: partialMethod, key }));
  };
  const unpaid = useMemo(() => ledger?.invoices.filter((i) => !i.isPaid) ?? [], [ledger]);
  const oldestUnpaid = useMemo(() => {
    let oldest: number | null = null;
    for (const inv of unpaid) {
      const d = daysSince(inv.date);
      if (d !== null && (oldest === null || d > oldest)) oldest = d;
    }
    return oldest;
  }, [unpaid]);

  // Mark-all confirmation uses the app's own Sheet (white + brand blue) rather
  // than the system Alert.alert (whose dark iOS panel + red "Confirm" clashed
  // with every other confirm flow on this page).
  const [markAllOpen, setMarkAllOpen] = useState(false);
  const confirmMarkAll = () => {
    if (!ledger || !hasDebt || markAll.isPending) return;
    setMarkAllOpen(true);
  };
  const closeMarkAll = () => {
    if (markAll.isPending) return;
    setMarkAllOpen(false);
  };

  return (
    <Screen onRefresh={refresh} refreshing={ledgerQ.isRefetching}>
      {/* The web's BackLink: a right-pointing caret then the list's name. Under
          RTL the caret lands on the right edge, exactly as the capture shows. */}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("mobile.customers.backToList")}
        hitSlop={8}
        style={styles.crumb}
        onPress={() => router.navigate("/customers")}
      >
        <ChevronBack size={16} color={colors.textSecondary} />
        <Text style={styles.crumbText}>{t("app.customers.title")}</Text>
      </Pressable>

      {notice ? (
        <View style={[styles.notice, notice.kind === "error" ? styles.noticeError : styles.noticeSuccess]}>
          <Text
            style={[styles.noticeText, notice.kind === "error" ? styles.noticeTextError : styles.noticeTextSuccess]}
            testID="customer-notice"
          >
            {notice.text}
          </Text>
        </View>
      ) : null}

      {ledgerQ.isPending && !ledgerQ.data ? (
        <>
          <SkeletonDetailHeader withAvatar avatarSize={56} />
          <SkeletonListRow count={5} avatarSize={0} trailingWidth={80} height={64} />
        </>
      ) : !ledger ? (
        <View style={styles.emptyWrap}>
          <ShoppingCart size={44} color={colors.textSecondary} />
          <EmptyState
            title={
              ledgerQ.error
                ? t("mobile.customers.loadFailed")
                : t("mobile.customers.noInvoicesBranch")
            }
          />
          {/* Pull-to-refresh is the only other way back from a failed load,
              and nothing on a near-empty screen suggests it exists. */}
          {ledgerQ.error ? (
            <Button variant="outline" label={t("app.common.retry")} onPress={refresh} />
          ) : null}
        </View>
      ) : (
        <>
          {/* Identity — who this customer is. Avatar circle + name + phone
              + branch. The card used to be overloaded with debt + stats +
              action buttons; those live in their own cards below now. */}
          <Card style={styles.identityCard}>
            <View style={styles.identityRow}>
              <View style={styles.avatar}>
                <Image
                  source={require("../../../../assets/images/user.png")}
                  style={styles.avatarImage}
                  tintColor={colors.onAccent}
                />
              </View>
              <View style={styles.headMain}>
                <Text numberOfLines={1} style={[styles.name, styles.onAccentText]}>
                  {ledger.customerName?.trim() || ledger.customerPhone || phone}
                </Text>
                {ledger.customerPhone ? (
                  <View style={styles.phoneRow}>
                    <Phone size={14} color={colors.onAccent} />
                    {/* LRI…PDI: writingDirection is iOS-only; Android would trail the plus. */}
                    <Text numberOfLines={1} style={[styles.meta, styles.ltr, styles.onAccentMeta]}>
                      {`\u2066${ledger.customerPhone}\u2069`}
                    </Text>
                  </View>
                ) : null}
                {branchName ? (
                  <Text numberOfLines={1} style={[styles.branch, styles.onAccentMeta]}>
                    {t("mobile.customers.branchData", { branch: branchName })}
                  </Text>
                ) : null}
              </View>
            </View>

            {/* كشف حساب العميل — a read-only share action, so no permission
                gate: anyone looking at the ledger can hand the customer a
                printable copy of it. Renders a PDF and opens the OS share
                sheet (WhatsApp / Files / Mail). */}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("mobile.customers.accountStatement")}
              onPress={() => shareStatement.mutate(phone)}
              disabled={statementBusy}
              testID="customer-share-statement"
              style={({ pressed }) => [
                styles.statementRow,
                styles.statementRowOnAccent,
                pressed && styles.statementRowPressed,
                statementBusy && styles.statementRowDisabled,
              ]}
            >
              <View style={styles.statementIcon}>
                {statementBusy ? (
                  <ActivityIndicator size="small" color={colors.onAccent} />
                ) : (
                  <FileText size={18} color={colors.onAccent} />
                )}
              </View>
              <Text style={[styles.statementLabel, styles.onAccentText]}>
                {t("mobile.customers.accountStatement")}
              </Text>
            </Pressable>
          </Card>

          {/* Debt — its own card, warning-tinted, with the big number + badges
              + action buttons grouped together. A customer at zero debt
              never sees this. */}
          {hasDebt ? (
            <Card style={styles.debtCard}>
              <Text style={styles.debtLabel}>
                {t("mobile.customers.outstandingFromCustomer")}
              </Text>
              <Text style={styles.debtValue} testID="customer-outstanding">
                {money(ledger.outstandingBalance)}
              </Text>
              <View style={styles.debtMeta}>
                <Badge
                  label={t(`mobile.customers.unpaidCount${countForm(unpaid.length)}`, { n: unpaid.length })}
                  variant="outofstock"
                />
                {oldestUnpaid !== null ? (
                  <Badge
                    label={t("mobile.customers.oldestUnpaidDays", { n: oldestUnpaid })}
                    variant={oldestUnpaid >= 30 ? "outofstock" : "lowstock"}
                  />
                ) : null}
              </View>
              {canModifySales ? (
                <View style={styles.actions}>
                  <Button
                    label={t("mobile.customers.payPartial")}
                    variant="outline"
                    onPress={openPartial}
                    loading={partialPay.isPending}
                    testID="customer-pay-partial"
                  />
                  <Button
                    label={t("mobile.customers.markAllPaid")}
                    onPress={confirmMarkAll}
                    loading={markAll.isPending}
                  />
                </View>
              ) : null}
            </Card>
          ) : null}

          {/* Stats — lifetime value, paid balance, invoice count, last visit.
              Pulled out of the identity card so it reads as a separate "KPI
              block" the way the dashboard's figures do. */}
          <Card>
            <View style={styles.statGrid}>
              <Stat
                icon={<Wallet size={14} color={colors.textSecondary} />}
                label={t("app.customers.row.lifetime")}
                value={money(ledger.lifetimeValue)}
              />
              <Stat
                icon={<CheckCircle size={14} color={colors.textSecondary} />}
                label={t("app.sales.deferred.markPaid")}
                value={money(ledger.paidBalance)}
              />
              <Stat
                icon={<Receipt size={14} color={colors.textSecondary} />}
                label={t("mobile.customers.invoiceCount")}
                value={String(ledger.invoiceCount)}
              />
              <Stat
                icon={<CalendarBlank size={14} color={colors.textSecondary} />}
                label={t("mobile.customers.lastVisit")}
                value={ledger.lastVisit ? shortDate(ledger.lastVisit) : "—"}
              />
            </View>
          </Card>

          {/* Loyalty wallet — points + store credit for this branch. Zero
              balances are still shown: "0 points" tells the cashier the
              programme is on but the customer has not earned yet. */}
          <Card>
            <View style={styles.sectionHead}>
              <Coins size={18} color={colors.textSecondary} />
              <Text style={styles.sectionTitle}>{t("mobile.customers.walletTitle")}</Text>
            </View>
            {walletQ.isPending && !walletQ.data ? (
              <SkeletonText lines={2} />
            ) : walletQ.isError ? (
              <Text style={styles.meta}>{t("app.common.error")}</Text>
            ) : (
              <View style={styles.walletRow}>
                <View style={styles.walletCell}>
                  <View style={styles.statLabelRow}>
                    <Star size={14} color={colors.textSecondary} />
                    <Text numberOfLines={1} style={styles.statLabel}>
                      {t("mobile.customers.walletPoints")}
                    </Text>
                  </View>
                  <Text numberOfLines={1} style={styles.walletValue}>
                    {String(walletQ.data?.wallet.points ?? 0)}
                  </Text>
                </View>
                <View style={styles.walletCell}>
                  <View style={styles.statLabelRow}>
                    <Wallet size={14} color={colors.textSecondary} />
                    <Text numberOfLines={1} style={styles.statLabel}>
                      {t("mobile.customers.walletCredit")}
                    </Text>
                  </View>
                  <Text numberOfLines={1} style={styles.walletValue}>
                    {money(walletQ.data?.wallet.credit ?? 0)}
                  </Text>
                </View>
              </View>
            )}
          </Card>

          <View style={styles.section}>
            <View style={styles.sectionHead}>
              <Receipt size={18} color={colors.textSecondary} />
              <Text style={styles.sectionTitle}>{t("mobile.customers.invoiceHistory")}</Text>
            </View>

            <View style={styles.ledger}>
              {ledger.invoices.map((inv, index) => {
                const events = paymentsByInvoice.get(inv.invoiceId) ?? [];
                const partial = !inv.isPaid && inv.amountPaid > 0;
                // A sale recorded before invoices existed has no INV- id; the
                // ledger falls back to the sale id (repo/customers.ts
                // `r.invoiceId ?? r.id`), but /api/sales/settle filters on
                // invoice_id only, so settling it one-by-one always answers
                // NOTHING_TO_SETTLE. Say so instead of offering a dead tap.
                const legacy = inv.saleIds.includes(inv.invoiceId);
                // Gated like "Mark all paid" above: /settle is due to require
                // modify_sales (doc 02), and a sheet that can only fail is
                // worse than no sheet.
                const settleable = canModifySales && !legacy && !inv.isPaid && inv.balance > 0;
                // Always a string, recomputed from THIS render's paid state.
                // The row keeps its key across a settle, and on Android
                // (Fabric) a label that goes from a string to `undefined` is
                // not reliably cleared from the node's contentDescription —
                // TalkBack kept reading "تسجيل دفعة على فاتورة …" on a row
                // that visually showed مدفوع. A fresh string for every state
                // is always applied.
                const a11yLabel = settleable
                  ? t("mobile.customers.settleFor", { id: inv.invoiceId })
                  : inv.isPaid
                    ? t("mobile.customers.invoicePaidLabel", { id: inv.invoiceId })
                    : partial
                      ? t("mobile.customers.invoicePartialLabel", {
                          id: inv.invoiceId,
                          amount: money(inv.balance),
                        })
                      : t("mobile.customers.invoiceUnpaidLabel", {
                          id: inv.invoiceId,
                          amount: money(inv.balance),
                        });
                return (
                  <Pressable
                    key={inv.invoiceId}
                    disabled={!settleable}
                    accessibilityRole={settleable ? "button" : "text"}
                    accessibilityState={{ disabled: !settleable }}
                    accessibilityLabel={a11yLabel}
                    onPress={() => setSettleTarget(inv)}
                    // e2e: a flow taps the first settleable card by id.
                    testID={settleable ? "customer-invoice-settleable" : "customer-invoice"}
                    style={({ pressed }) => [
                      styles.invoice,
                      index > 0 && styles.invoiceDivided,
                      !inv.isPaid && styles.invoiceUnpaid,
                      pressed && settleable && styles.invoicePressed,
                    ]}
                  >
                    <View style={styles.invoiceHead}>
                      <View style={styles.invoiceMain}>
                        <View style={styles.invoiceIdRow}>
                          <Text numberOfLines={1} style={styles.invoiceId}>
                            {inv.invoiceId}
                          </Text>
                          {inv.isPaid ? (
                            <Badge label={t("app.sales.deferred.markPaid")} variant="success" />
                          ) : partial ? (
                            <Badge label={t("app.purchases.paymentBadge.partial")} variant="lowstock" />
                          ) : (
                            <Badge label={t("app.activityLabels.paymentMethods.deferred")} variant="outofstock" />
                          )}
                        </View>
                        <Text style={styles.invoiceMeta}>
                          {t(`mobile.customers.invoiceMeta${countForm(inv.lines.length)}`, { date: shortDate(inv.date), n: inv.lines.length })}
                          {inv.paidAt ? ` ${t("mobile.customers.paidOn", { date: shortDate(inv.paidAt) })}` : ""}
                        </Text>
                      </View>

                      <View style={styles.invoiceTotals}>
                        <Text numberOfLines={1} style={styles.invoiceTotal}>
                          {money(inv.total)}
                        </Text>
                        {partial ? (
                          <>
                            <Text numberOfLines={1} style={styles.paidLine}>
                              {t("mobile.customers.paid", { amount: money(inv.amountPaid) })}
                            </Text>
                            <Text numberOfLines={1} style={styles.dueLine}>
                              {t("mobile.customers.remaining", { amount: money(inv.balance) })}
                            </Text>
                          </>
                        ) : null}
                      </View>
                    </View>

                    <View style={styles.lines}>
                      {inv.lines.map((l) => (
                        <View key={l.saleId} style={styles.lineRow}>
                          <Text numberOfLines={1} style={styles.lineName}>
                            {l.productName} ×{l.quantity}
                          </Text>
                          <Text numberOfLines={1} style={styles.lineTotal}>
                            {money(l.lineTotal)}
                          </Text>
                        </View>
                      ))}
                    </View>

                    {events.length > 0 ? (
                      <View style={styles.timeline}>
                        <Text style={styles.timelineTitle}>{t("mobile.customers.paymentLog")}</Text>
                        {events.map((p) => {
                          // A rejected transfer voids its payment: struck
                          // through, excluded from every sum (03 §F).
                          const voided = Boolean(p.voidedAt);
                          const openable = Boolean(p.collectionId) && collectionAccess.canView;
                          const body = (
                            <>
                              <View style={styles.eventMain}>
                                <Text style={[styles.eventDate, voided && styles.eventVoided]}>
                                  {shortDate(p.recordedAt)}
                                </Text>
                                <Badge
                                  label={METHOD_LABELS()[p.method] ?? t("mobile.customers.previousPayment")}
                                  variant={
                                    p.method === "cash"
                                      ? "success"
                                      : p.method === "initial"
                                        ? "neutral"
                                        : "accent"
                                  }
                                />
                                {voided ? (
                                  <CollectionBadge status="rejected" />
                                ) : p.collectionStatus === "pending" ? (
                                  <CollectionBadge status="pending" />
                                ) : null}
                                {p.recordedByName ? (
                                  <Text numberOfLines={1} style={styles.eventBy}>
                                    {p.recordedByName}
                                  </Text>
                                ) : null}
                              </View>
                              <Text numberOfLines={1} style={[styles.eventAmount, voided && styles.eventVoided]}>
                                {money(p.amount)}
                              </Text>
                            </>
                          );
                          return openable ? (
                            <Pressable
                              key={p.id}
                              style={styles.eventRow}
                              accessibilityRole="button"
                              onPress={() => router.push(`/collections/${encodeURIComponent(p.collectionId!)}`)}
                              testID={`customer-payment-${p.id}`}
                            >
                              {body}
                            </Pressable>
                          ) : (
                            <View key={p.id} style={styles.eventRow} testID={`customer-payment-${p.id}`}>
                              {body}
                            </View>
                          );
                        })}
                      </View>
                    ) : null}

                    {settleable ? (
                      <Text style={styles.tapHint}>{t("mobile.customers.tapToSettle")}</Text>
                    ) : legacy && !inv.isPaid && inv.balance > 0 ? (
                      <Text style={styles.legacyHint}>{t("mobile.customers.legacyNoSettle")}</Text>
                    ) : null}
                  </Pressable>
                );
              })}
            </View>
          </View>
        </>
      )}

      <SettleSheet
        invoice={settleTarget}
        busy={settle.isPending}
        error={settle.isError ? settleErrorMessage(settle.error) : null}
        collectionsOn={collectionsOn}
        accounts={accountsQ.accounts}
        accountsState={accountsQ.state}
        branchId={accountsQ.branchId}
        requireAccount={settingsQ.data?.collectionsRequireAccount ?? true}
        onClose={() => {
          if (settle.isPending) return;
          settle.reset();
          setSettleTarget(null);
        }}
        onSubmit={(amount, method, extras, key) => {
          if (!settleTarget) return;
          const invoice = settleTarget;
          void once(() => settle.mutateAsync({ invoice, amount, method, extras, key }));
        }}
      />

      {/* Partial-pay sheet — settles the ledger oldest-first with a typed
          amount. Collections (instapay/wallet) deliberately absent here to
          keep the top-level flow simple; owners who want per-invoice settle
          with a transfer still tap an invoice row. */}
      <Sheet
        visible={partialOpen}
        onClose={partialPay.isPending ? () => {} : closePartial}
        title={t("mobile.customers.payPartialTitle")}
        testID="partial-pay"
        primaryAction={{
          label: `${t("app.customers.settle.submit")} · ${money(partialResolved)}`,
          onPress: submitPartial,
          loading: partialPay.isPending,
          disabled: partialResolved <= 0,
          testID: "partial-pay-submit",
        }}
        secondaryAction={{
          label: t("app.common.cancel"),
          onPress: closePartial,
          disabled: partialPay.isPending,
        }}
      >
        <Text style={styles.sheetSub}>
          {t("mobile.customers.payPartialMax", { amount: money(partialMax) })}
        </Text>
        <Field
          label={t("app.customers.settle.amountLabel")}
          value={partialAmount}
          onChangeText={(v) => setPartialAmount(sanitizeNumberField(v, SETTLE_AMOUNT))}
          keyboardType="decimal-pad"
          maxLength={NUMBER_TEXT_MAX}
          autoCorrect={false}
          ltr
          error={partialAmount.trim() ? numberFieldError(partialR, t) : null}
          editable={!partialPay.isPending}
          testID="partial-pay-amount"
        />
        {partialOverpay ? (
          <Text style={styles.hint}>{t("app.customers.settle.overpayHint")}</Text>
        ) : null}
        <Text style={styles.fieldLabel}>{t("app.customers.settle.methodLabel")}</Text>
        <Segmented items={METHODS(collectionsOn)} value={partialMethod} onChange={(m) => setPartialMethod(m as Method)} />
        <Text style={styles.sheetSub}>{t("mobile.customers.payPartialHint")}</Text>
      </Sheet>

      {/* Confirm-before-wipe sheet for Mark-all-paid. Matches the app's
          Sheet + brand-blue primary / grey secondary — no more red native alert. */}
      <Sheet
        visible={markAllOpen}
        onClose={closeMarkAll}
        title={t("mobile.customers.markAllPaid")}
        testID="mark-all-confirm"
        primaryAction={{
          label: t("app.common.confirm"),
          onPress: () => void once(() => markAll.mutateAsync()),
          loading: markAll.isPending,
          testID: "mark-all-confirm-submit",
        }}
        secondaryAction={{
          label: t("app.common.cancel"),
          onPress: closeMarkAll,
          disabled: markAll.isPending,
        }}
      >
        <Text style={styles.sheetSub}>
          {t("mobile.customers.markAllConfirm", {
            amount: money(ledger?.outstandingBalance ?? 0),
          })}
        </Text>
      </Sheet>
    </Screen>
  );
}

/**
 * Port of apps/web/components/customers/InvoiceSettleModal.tsx as a bottom
 * sheet: amount defaults to the remaining balance and is capped at it, method
 * is a 3-way segment. The invoice's own payment log is already on the card
 * behind the sheet, so it is not repeated here.
 */
function SettleSheet({
  invoice,
  busy,
  error,
  collectionsOn,
  accounts,
  accountsState,
  branchId,
  requireAccount,
  onClose,
  onSubmit,
}: {
  invoice: LedgerInvoice | null;
  busy: boolean;
  error: string | null;
  collectionsOn: boolean;
  accounts: readonly collectionsApi.CollectionAccountDTO[] | null;
  accountsState: AccountsState;
  branchId: string | null;
  requireAccount: boolean;
  onClose: () => void;
  onSubmit: (amount: number, method: Method, extras: SettleExtras, idempotencyKey: string) => void;
}) {
  const [amountInput, setAmountInput] = useState("");
  const [method, setMethod] = useState<Method>("cash");
  const [accountId, setAccountId] = useState<string | null>(null);
  const [payerLast4, setPayerLast4] = useState("");
  const [payerRef, setPayerRef] = useState("");
  // Idempotency-Key minted when the sheet opens (per invoice). An identical
  // retry reuses it (replay, never a second payment); a CHANGED body gets a
  // fresh one — the route answers 409 IDEMPOTENCY_MISMATCH otherwise.
  const keyRef = useRef<{ sig: string | null; key: string } | null>(null);

  // Reset per invoice, not per render: reopening for a different invoice must
  // not carry the previous amount — or method, account, payer — over.
  useEffect(() => {
    if (invoice) {
      setAmountInput(String(invoice.balance));
      setMethod("cash");
      setAccountId(null);
      setPayerLast4("");
      setPayerRef("");
      keyRef.current = { sig: null, key: newIdempotencyKey() };
    }
  }, [invoice]);

  const balance = invoice?.balance ?? 0;
  const amountR = parseNumberField(amountInput, SETTLE_AMOUNT);
  const typed = amountR.ok ? (amountR.value ?? 0) : 0;
  const amount = Math.max(0, Math.min(typed, balance));
  const wouldOverpay = typed > balance;

  const digital = collectionsOn && isDigitalMethod(method);
  const listed = digital ? accountsForMethod(method, accounts, branchId) : [];
  const fields = {
    paymentMethod: method,
    collectionAccountId: accountId,
    payerPhoneLast4: payerLast4,
    payerReference: payerRef,
    collectionParts: [],
  };
  const validation = validateTransfer(fields, {
    total: amount,
    collectionsOn,
    requireAccount,
    accounts: accountsState === "unknown" ? null : listed,
  });
  const extras: SettleExtras = collectionOptionsFromCart(fields, amount, collectionsOn);
  const pickMethod = (m: Method) => {
    setMethod(m);
    setAccountId(collectionsOn && isDigitalMethod(m) ? defaultAccountFor(m, accounts, branchId) : null);
    setPayerLast4("");
    setPayerRef("");
  };
  const submit = () => {
    const sig = JSON.stringify([amount, method, extras]);
    if (!keyRef.current) keyRef.current = { sig: null, key: newIdempotencyKey() };
    if (keyRef.current.sig !== null && keyRef.current.sig !== sig) keyRef.current = { sig, key: newIdempotencyKey() };
    keyRef.current.sig = sig;
    onSubmit(amount, method, extras, keyRef.current.key);
  };

  return (
    <Sheet
      visible={Boolean(invoice)}
      onClose={onClose}
      title={t("app.customers.settle.title")}
      testID="settle"
      bodyStyle={styles.sheetBody}
      primaryAction={{
        label: `${t("app.customers.settle.submit")} · ${money(amount)}`,
        onPress: submit,
        loading: busy,
        disabled: amount <= 0 || !amountR.ok || !validation.ok,
        testID: "settle-submit",
      }}
      secondaryAction={{ label: t("app.common.cancel"), onPress: onClose, disabled: busy }}
    >
      {invoice ? (
        <Text style={styles.sheetSub}>
          {/* LRI…PDI: the Latin id must not be the paragraph's first strong
              character, or TextKit lays the whole Arabic line out LTR. */}
          {`\u2066${invoice.invoiceId}\u2069`} · {t("mobile.customers.remaining", { amount: money(invoice.balance) })}
        </Text>
      ) : null}
      {invoice && invoice.amountPaid > 0 ? (
        <Text style={styles.sheetSub}>
          {t("mobile.customers.paid", { amount: money(invoice.amountPaid) })}
        </Text>
      ) : null}

      <Field
        label={t("app.customers.settle.amountLabel")}
        value={amountInput}
        onChangeText={(v) => setAmountInput(sanitizeNumberField(v, SETTLE_AMOUNT))}
        keyboardType="decimal-pad"
        maxLength={NUMBER_TEXT_MAX}
        autoCorrect={false}
        ltr
        error={amountInput.trim() ? numberFieldError(amountR, t) : null}
        editable={!busy}
        testID="settle-amount"
      />
      {wouldOverpay ? (
        <Text style={styles.hint}>{t("app.customers.settle.overpayHint")}</Text>
      ) : null}

      <Text style={styles.fieldLabel}>{t("app.customers.settle.methodLabel")}</Text>
      <Segmented items={METHODS(collectionsOn)} value={method} onChange={pickMethod} />

      {digital ? (
        <View style={styles.transfer} testID="settle-transfer" collapsable={false}>
          {listed.length > 0 ? (
            <>
              <Text style={styles.fieldLabel}>{t("app.collections.pos.pickAccount")}</Text>
              <AccountPicker
                accounts={listed}
                value={accountId}
                onChange={setAccountId}
                testIDPrefix="settle-collection-account-"
              />
              {validation.errors.includes("account_required") ? (
                <Text style={styles.errorText}>{t("app.collections.pos.accountRequired")}</Text>
              ) : null}
            </>
          ) : (
            <Text style={styles.hint}>
              {accountsState === "unknown" ? t("app.collections.pos.accountsUnknown") : t("app.collections.pos.noAccounts")}
            </Text>
          )}
          <Field
            label={t("app.collections.pos.payerLast4Label")}
            value={payerLast4}
            onChangeText={(v) => setPayerLast4(cleanLast4Input(v))}
            keyboardType="number-pad"
            maxLength={4}
            ltr
            editable={!busy}
            testID="settle-payer"
          />
          {validation.errors.includes("payer_last4_invalid") ? (
            <Text style={styles.errorText}>{t("app.collections.pos.payerLast4Invalid")}</Text>
          ) : null}
          <Field
            label={t("app.collections.pos.referenceLabel")}
            value={payerRef}
            onChangeText={setPayerRef}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={16}
            ltr
            editable={!busy}
            testID="settle-ref"
          />
          {validation.errors.includes("reference_invalid") ? (
            <Text style={styles.errorText}>{t("app.collections.pos.referenceInvalid")}</Text>
          ) : null}
          <Text style={styles.warnText}>{t("app.collections.pos.noScreenshot")}</Text>
        </View>
      ) : null}

      {error ? <Text style={styles.errorText}>{error}</Text> : null}
    </Sheet>
  );
}

/** The web's four-up Stat: a small icon + label line, value underneath. */
function Stat({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
}) {
  return (
    <View style={styles.stat}>
      <View style={styles.statLabelRow}>
        {icon}
        <Text numberOfLines={1} style={styles.statLabel}>
          {label}
        </Text>
      </View>
      <Text numberOfLines={1} style={styles.statValue}>
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  crumb: { flexDirection: "row", alignItems: "center", gap: spacing.xs, minHeight: 44 },
  crumbText: { fontFamily: fonts.medium, fontSize: 14, color: colors.textSecondary, ...RTL_TEXT },

  notice: { borderRadius: radius.lg, borderWidth: 1, padding: spacing.md },
  noticeSuccess: { backgroundColor: colors.successLight, borderColor: colors.successStrong },
  noticeError: { backgroundColor: colors.dangerLight, borderColor: colors.danger },
  noticeText: { fontFamily: fonts.medium, fontSize: 13, ...RTL_TEXT },
  noticeTextSuccess: { color: colors.successStrong },
  noticeTextError: { color: colors.danger },

  emptyWrap: { alignItems: "center", paddingTop: spacing.xxl * 2, gap: spacing.md },

  headRow: { flexDirection: "row", alignItems: "flex-start", gap: spacing.md },
  identityRow: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  avatar: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  // tintColor is applied as a prop on <Image> (Fabric's style path doesn't
  // consistently tint PNGs on both platforms); here we size + fit only.
  avatarImage: { width: 32, height: 32, resizeMode: "contain" },
  headMain: { flex: 1, minWidth: 0, gap: 4 },
  name: { fontFamily: fonts.bold, fontSize: 20, color: colors.text, ...RTL_TEXT },
  phoneRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  meta: { ...RTL_TEXT, flexShrink: 1, fontFamily: fonts.regular, fontSize: 14, color: colors.textSecondary },
  // A phone starts with "+", which an RTL paragraph pushes to the end
  // ("201…+"). Pin the paragraph direction; the row still flows RTL.
  ltr: { writingDirection: "ltr" },
  branch: { fontFamily: fonts.regular, fontSize: 12, color: colors.textSecondary, ...RTL_TEXT },

  // Identity card is the hero of the detail page — paints it in the brand
  // accent so a customer feels distinct from the generic info cards below.
  // All text/icons on this card use `onAccentText` / `onAccentMeta` so they
  // stay AAA readable on blue.
  identityCard: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },
  onAccentText: { color: colors.onAccent },
  onAccentMeta: { color: "rgba(255,255,255,0.78)" },

  // The "كشف حساب" row sits inside the identity card as a secondary action:
  // a divider above (marginTop + borderTop) echoes the receipt page's "pay"
  // row pattern and keeps the identity card from looking like plain text.
  statementRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    marginTop: spacing.md,
    paddingTop: spacing.md,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  statementRowPressed: { opacity: 0.7 },
  statementRowDisabled: { opacity: 0.6 },
  // Divider needs to be visible on blue — the default border is nearly the
  // same hue, so swap to a soft white at low opacity.
  statementRowOnAccent: { borderTopColor: "rgba(255,255,255,0.22)" },
  statementIcon: {
    width: 24,
    height: 24,
    alignItems: "center",
    justifyContent: "center",
  },
  statementLabel: {
    ...RTL_TEXT,
    flex: 1,
    fontFamily: fonts.bold,
    fontSize: 14,
    color: colors.accent,
  },

  // The trailing block is end-aligned as a unit ("right" = END under the
  // Fabric swap) so label and amount share the card's far edge.
  debtBlock: { alignItems: "flex-end", flexShrink: 0, gap: 2 },
  debtLabel: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 12, color: colors.textSecondary },
  debtValue: {
    ...RTL_TEXT,
    fontFamily: fonts.bold,
    fontSize: 26,
    color: colors.warningStrong,
    fontVariant: ["tabular-nums"],
  },
  debtMeta: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginTop: spacing.md },

  statGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    rowGap: spacing.md,
  },
  debtCard: {
    backgroundColor: colors.warningLight,
    borderColor: colors.warning,
    gap: spacing.sm,
  },
  // 50% columns with an end-side gutter so the left column's value never
  // butts up against the right column's label. Web uses `gap-3`.
  // flex-start so label row and value both hug the start edge — a stretched
  // value Text falls back to its own first-strong character and drifts left.
  stat: { width: "50%", paddingEnd: spacing.md, gap: 2, alignItems: "flex-start" },
  statLabelRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  statLabel: { flexShrink: 1, fontFamily: fonts.regular, fontSize: 12, color: colors.textSecondary, ...RTL_TEXT },
  statValue: {
    fontFamily: fonts.bold,
    fontSize: 14,
    color: colors.text,
    fontVariant: ["tabular-nums"],
    ...RTL_TEXT,
  },
  actions: { marginTop: spacing.lg, gap: spacing.sm },

  // Same 50% + end-gutter columns as `stat`, so the wallet's second column
  // starts on the stats grid's second column (a row gap + flex:1 put it ~6pt off).
  walletRow: { flexDirection: "row", marginTop: spacing.md },
  walletCell: { width: "50%", paddingEnd: spacing.md, gap: 2, alignItems: "flex-start" },
  walletValue: {
    fontFamily: fonts.bold,
    fontSize: 16,
    color: colors.text,
    fontVariant: ["tabular-nums"],
    ...RTL_TEXT,
  },

  section: { gap: spacing.md },
  sectionHead: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  sectionTitle: { fontFamily: fonts.bold, fontSize: 16, color: colors.text, ...RTL_TEXT },

  ledger: {
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: "hidden",
    ...elevation.card,
  },
  invoice: { padding: spacing.lg, gap: spacing.sm },
  invoiceDivided: { borderTopWidth: 1, borderTopColor: colors.border },
  invoiceUnpaid: { backgroundColor: colors.warningLight },
  invoicePressed: { backgroundColor: colors.warningTint },
  invoiceHead: { flexDirection: "row", alignItems: "flex-start", gap: spacing.md },
  invoiceMain: { flex: 1, minWidth: 0, gap: 4 },
  invoiceIdRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, flexWrap: "wrap" },
  invoiceId: { ...RTL_TEXT, flexShrink: 1, fontFamily: fonts.medium, fontSize: 14, color: colors.text },
  invoiceMeta: { fontFamily: fonts.regular, fontSize: 12, color: colors.textSecondary, ...RTL_TEXT },
  invoiceTotals: { alignItems: "flex-start", flexShrink: 0, gap: 2 },
  invoiceTotal: {
    ...RTL_TEXT,
    fontFamily: fonts.bold,
    fontSize: 16,
    color: colors.text,
    fontVariant: ["tabular-nums"],
  },
  paidLine: {
    ...RTL_TEXT,
    fontFamily: fonts.regular,
    fontSize: 12,
    color: colors.successStrong,
    fontVariant: ["tabular-nums"],
  },
  dueLine: {
    ...RTL_TEXT,
    fontFamily: fonts.semibold,
    fontSize: 12,
    color: colors.warningStrong,
    fontVariant: ["tabular-nums"],
  },
  tapHint: { fontFamily: fonts.medium, fontSize: 12, color: colors.accent, ...RTL_TEXT },
  // Muted on purpose: it explains why there is nothing to tap.
  legacyHint: { fontFamily: fonts.regular, fontSize: 12, color: colors.textSecondary, ...RTL_TEXT },

  lines: { gap: 2 },
  lineRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  lineName: { flex: 1, minWidth: 0, fontFamily: fonts.regular, fontSize: 12, color: colors.textSecondary, ...RTL_TEXT },
  lineTotal: {
    ...RTL_TEXT,
    flexShrink: 0,
    fontFamily: fonts.regular,
    fontSize: 12,
    color: colors.textSecondary,
    fontVariant: ["tabular-nums"],
  },

  timeline: {
    marginTop: spacing.xs,
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    gap: spacing.xs,
  },
  timelineTitle: { fontFamily: fonts.regular, fontSize: 11, color: colors.textSecondary, ...RTL_TEXT },
  eventRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  eventMain: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: spacing.sm },
  eventDate: { ...RTL_TEXT, flexShrink: 0, fontFamily: fonts.regular, fontSize: 12, color: colors.textSecondary },
  eventBy: { flexShrink: 1, fontFamily: fonts.regular, fontSize: 11, color: colors.textSecondary, ...RTL_TEXT },
  eventAmount: {
    ...RTL_TEXT,
    flexShrink: 0,
    fontFamily: fonts.bold,
    fontSize: 13,
    color: colors.successStrong,
    fontVariant: ["tabular-nums"],
  },

  // Settle sheet
  sheetBody: { gap: spacing.md },
  sheetSub: { fontFamily: fonts.regular, fontSize: 13, color: colors.textSecondary, ...RTL_TEXT },
  fieldLabel: { fontFamily: fonts.medium, fontSize: 13, color: colors.textSecondary, ...RTL_TEXT },
  hint: { fontFamily: fonts.regular, fontSize: 12, color: colors.warningStrong, ...RTL_TEXT },
  errorText: { fontFamily: fonts.medium, fontSize: 13, color: colors.danger, ...RTL_TEXT },
  transfer: { gap: spacing.sm },
  warnText: { fontFamily: fonts.medium, fontSize: 13, color: colors.warningStrong, ...RTL_TEXT },
  eventVoided: { textDecorationLine: "line-through", color: colors.textSecondary },
});
