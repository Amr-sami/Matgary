import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import {
  SkeletonListRow,
  SkeletonSelectorRows,
} from "@/components/ui/skeleton";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowCounterClockwiseIcon as ArrowCounterClockwise } from "phosphor-react-native/src/icons/ArrowCounterClockwise";
import { ApiError, catalog, type ListEnvelope, type SaleLine } from "@matgary/api-client";

import { api } from "@/api/client";
import { t } from "@/i18n";
import { Screen } from "@/components/layout/Screen";
import { Button } from "@/components/ui/Button";
import { ChevronForward } from "@/components/ui/Chevron";
import { Chip } from "@/components/ui/Chip";
import { EmptyState } from "@/components/ui/EmptyState";
import { DateField } from "@/components/ui/DateField";
import { Field } from "@/components/ui/Field";
import { SearchField } from "@/components/ui/SearchField";
import { Sheet } from "@/components/ui/Sheet";
import { StatCard } from "@/components/ui/StatCard";
import { money, shortDate } from "@/lib/format";
import { useSession } from "@/stores/session";
import { RTL_TEXT } from "@/theme/rtl";
import { MIN_TOUCH, colors, elevation, fonts, radius, spacing } from "@/theme/tokens";
import { validationErrorText } from "@/lib/server-validation";
import { RETURN_REASON_MAX } from "@/lib/field-rules";
import { useSingleFlight } from "@/hooks/useSingleFlight";
import { toLocalIsoDay } from "@/lib/day";

/**
 * Doc 02 §1.1 row 13 — Returns, RECOMPOSE: the web is a month-count tile plus
 * a 600px table with no filters. Native gets the tile, a date range
 * (today / 7d / 30d / custom), invoice search, and a card list.
 *
 * What the server offers (apps/web/app/api/returns/route.ts): GET takes
 * `?days=N` / `?all=1` only — `listReturns` in lib/repo/operations.ts accepts
 * a single `since` cutoff, no `to`, no invoice filter, no pagination. So the
 * range is sent as a coarse `days=` window and the exact [from, to] plus the
 * invoice search are applied here. There is nothing to paginate.
 *
 * A return row carries `saleId` but no invoice number or money value. Audit
 * 2026-12 follow-up (M2): the list asks the server for both (`withSale=1`)
 * instead of downloading every sales line of the window + 90 days to join
 * them here. The sales list itself (the take-return invoice picker) is
 * fetched only once the picker is needed: the modal is open or a `?saleId=`
 * preselect is pending — same query, same window, same picker as before.
 *
 * `?saleId=` (from a sales row's "return" action) preselects that line in the
 * take-return modal. If the line is not in the recent list it is fetched by id.
 */

/** Shape /api/returns actually answers (packages/api-client ReturnRecord is stale). */
interface ReturnRow {
  id: string;
  saleId: string;
  productId: string;
  productName: string;
  returnedQuantity: number;
  returnDate: string;
  reason: string | null;
  /** The parent line's invoice and unit price (`?withSale=1`); null when the
   *  sale is gone. */
  sale?: { invoiceId?: string; pricePerUnit: number } | null;
}

/** /api/sales rows carry these on top of SaleLine; the client type omits them. */
type SaleRow = SaleLine & { isReturned?: boolean; returnedQuantity?: number | null };

type RangeKey = "today" | "7d" | "30d" | "custom";
const RANGES = (): { key: RangeKey; label: string }[] => [
  { key: "today", label: t("app.dateRange.today") },
  { key: "7d", label: t("app.dateRange.7d") },
  { key: "30d", label: t("app.dateRange.30d") },
  { key: "custom", label: t("app.dateRange.custom") },
];

const DAY = 24 * 60 * 60 * 1000;
const MAX_DAYS = 730; // resolveSinceWindow clamps here

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}
/** "YYYY-MM-DD" -> local midnight, or null when malformed / impossible. */
function parseDay(s: string): Date | null {
  const m = /^\s*(\d{4})-(\d{1,2})-(\d{1,2})\s*$/.exec(s);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) return null;
  return d;
}
/** Local calendar day — the one helper (lib/day.ts). */
const toDay = toLocalIsoDay;

/**
 * What is still returnable on a line. The server keeps returns as a ledger
 * and caps every return at sold − already returned (recordReturnTx), so a
 * line can be returned in parts: 3 sold, 1 returned → 2 left.
 */
function returnable(l: SaleRow): number {
  return Math.max(0, l.quantitySold - (l.returnedQuantity ?? 0));
}

/** One invoice's lines for the return picker. */
interface InvoiceGroup {
  invoiceId: string;
  date: string | undefined;
  customer: string | null;
  lines: SaleRow[];
  remaining: number;
}

function groupInvoices(rows: SaleRow[]): InvoiceGroup[] {
  const m = new Map<string, InvoiceGroup>();
  for (const l of rows) {
    const g = m.get(l.invoiceId) ?? { invoiceId: l.invoiceId, date: l.saleDate, customer: null, lines: [], remaining: 0 };
    g.lines.push(l);
    g.remaining += returnable(l);
    g.customer = g.customer ?? l.customerName ?? l.customerPhone ?? null;
    m.set(l.invoiceId, g);
  }
  return [...m.values()].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
}

/**
 * Same helper as suppliers.tsx. The store's messageFor() has no `forbidden`
 * case and falls back to sign-in copy, which is wrong for a save.
 */
function errorMessage(error: unknown, fallback: string): string {
  if (!(error instanceof ApiError)) return fallback;
  // The returns route answers 400 with an Arabic sentence ("البيع غير موجود").
  if (error.code && /[؀-ۿ]/.test(error.code)) return error.code;
  switch (error.kind) {
    case "offline":
      return t("mobile.common.offline");
    case "timeout":
      return t("mobile.common.timeout");
    case "forbidden":
      return t("mobile.common.forbidden");
    case "validation":
      return validationErrorText(error, t) ?? t("mobile.common.checkInput");
    case "rateLimited":
      return t("mobile.common.tooManyAttempts");
    case "billing":
      return t("mobile.common.subscriptionInactive");
    case "server":
      return t("mobile.common.serverError");
    default:
      return fallback;
  }
}

/**
 * "INV-… · 1 قطعة · 17/09/2026" — invoice, count and date as ONE Text
 * scrambles in Arabic: a paragraph's base direction comes from its first
 * strong character (the Latin "I"), so the line lays out LTR — left-aligned,
 * with the neutrals around the Arabic word reordered ("1 17/09/2026 · قطعة").
 * Yoga's `direction` does not reach inside a paragraph. So every piece is its
 * own Text in a row: Yoga orders the pieces by the root direction, and each
 * piece is a single script that resolves on its own ("1 قطعة" → RTL, the
 * invoice and the date → LTR). No bidi marks, no per-text writingDirection.
 */
function MetaLine({
  invoice,
  count,
  date,
  stacked,
  testID,
}: {
  invoice?: string | null;
  count: number;
  date?: string | null;
  /**
   * Narrow rows (the picker, beside a chevron): the date takes its own second
   * line with no separator, instead of the row breaking around a "·".
   */
  stacked?: boolean;
  /** e2e: lands on the invoice Text so a flow can read / match the number. */
  testID?: string;
}) {
  const dateText = date ? shortDate(date) : null;
  return (
    <View style={styles.metaStack}>
      <View style={styles.metaRow}>
        {invoice ? (
          <Text numberOfLines={1} style={[styles.meta, styles.metaInvoice]} testID={testID}>
            {invoice}
          </Text>
        ) : null}
        {/* Each "·" is glued to the piece after it, so a wrap can only fall between units, never after a separator. */}
        <View style={styles.metaUnit}>
          {invoice ? <Text style={styles.meta}>{"·"}</Text> : null}
          <Text style={styles.meta}>{t(`mobile.common.pieces${countForm(count)}`, { n: count })}</Text>
        </View>
        {dateText && !stacked ? (
          <View style={styles.metaUnit}>
            <Text style={styles.meta}>{"·"}</Text>
            <Text style={styles.meta}>{dateText}</Text>
          </View>
        ) : null}
      </View>
      {dateText && stacked ? <Text style={styles.meta}>{dateText}</Text> : null}
    </View>
  );
}

/** Arabic counts 1 / 2 / 3–10 / 11+ differently; the dictionary carries One/Two/Few beside the default. */
function countForm(n: number): string {
  return n === 1 ? "One" : n === 2 ? "Two" : n >= 3 && n <= 10 ? "Few" : "";
}

export default function ReturnsScreen() {
  const qc = useQueryClient();
  const router = useRouter();
  const params = useLocalSearchParams<{ saleId?: string | string[]; invoiceId?: string | string[] }>();
  const preselectId = (Array.isArray(params.saleId) ? params.saleId[0] : params.saleId) || null;
  const me = useSession((s) => s.me);
  // POST /api/returns is gated on manage_returns (owners bypass). Hiding the
  // affordance saves a cashier filling the whole form only to get a 403.
  const canReturn = !!me && (me.isOwner || me.permissions.includes("manage_returns"));

  // ---- range -------------------------------------------------------------
  const [range, setRange] = useState<RangeKey>("30d");
  const [fromText, setFromText] = useState(() => toDay(new Date(Date.now() - 30 * DAY)));
  const [toText, setToText] = useState(() => toDay(new Date()));
  const [search, setSearch] = useState("");

  const now = new Date();
  const todayStart = startOfDay(now);
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

  // Presets end at the END of today, not "now": a memoised `now` would hide a
  // return recorded a minute after the screen rendered.
  const todayMs = todayStart.getTime();
  const bounds = useMemo((): { from: Date; to: Date; invalid: boolean } => {
    const endOfToday = new Date(todayMs + DAY - 1);
    if (range === "today") return { from: new Date(todayMs), to: endOfToday, invalid: false };
    if (range === "7d") return { from: new Date(todayMs - 6 * DAY), to: endOfToday, invalid: false };
    if (range === "30d") return { from: new Date(todayMs - 29 * DAY), to: endOfToday, invalid: false };
    const f = parseDay(fromText);
    const tt = parseDay(toText);
    if (!f || !tt || f > tt) return { from: new Date(todayMs), to: endOfToday, invalid: true };
    return { from: f, to: new Date(tt.getTime() + DAY - 1), invalid: false };
  }, [range, fromText, toText, todayMs]);

  // Server window: one `days=` cutoff wide enough for BOTH the selected range
  // and the month tile; the exact bounds are applied below. Custom with an
  // unparseable "from" falls back to full history so the user still sees rows.
  const monthDays = Math.ceil((now.getTime() - monthStart.getTime()) / DAY) + 1;
  // A window the server would clamp (list-window.ts caps `days` at MAX_DAYS)
  // also goes to full history: otherwise rows between `from` and the clamp
  // would be silently missing while the exact filter still claimed them.
  const rawDays = bounds.invalid ? null : Math.ceil((now.getTime() - bounds.from.getTime()) / DAY) + 1;
  const rangeDays = rawDays !== null && rawDays > MAX_DAYS ? null : rawDays;
  const returnsQuery = rangeDays === null ? "all=1" : `days=${Math.max(1, Math.max(rangeDays, monthDays))}`;
  // Sales predate their returns; give the join a margin behind the returns window.
  const salesQuery = rangeDays === null ? "all=1" : `days=${Math.min(MAX_DAYS, Math.max(rangeDays, monthDays) + 90)}`;

  const q = useQuery({
    queryKey: ["returns", returnsQuery, "withSale"],
    queryFn: async () => (await api.request<ListEnvelope<ReturnRow>>(`/api/returns?${returnsQuery}&withSale=1`)).data ?? [],
  });
  // `open` is declared with the modal state below; hoisted here because the
  // picker's sales list only loads while the picker can be shown.
  const [open, setOpen] = useState(false);
  const sales = useQuery({
    queryKey: ["sales", "for-returns", salesQuery],
    queryFn: async () => (await api.request<ListEnvelope<SaleRow>>(`/api/sales?${salesQuery}`)).data ?? [],
    enabled: open || !!preselectId,
  });
  const saleById = useMemo(() => {
    const m = new Map<string, SaleRow>();
    for (const s of sales.data ?? []) m.set(s.id, s);
    return m;
  }, [sales.data]);

  // ---- derived list --------------------------------------------------------
  const all = q.data ?? [];
  const monthRows = all.filter((r) => new Date(r.returnDate) >= monthStart);
  const amountOf = (r: ReturnRow) => {
    const s = r.sale;
    return s ? r.returnedQuantity * s.pricePerUnit : null;
  };
  const monthTotal = monthRows.reduce((sum, r) => sum + (amountOf(r) ?? 0), 0);

  const needle = search.trim().toLowerCase();
  const rows = all.filter((r) => {
    const d = new Date(r.returnDate);
    if (d < bounds.from || d > bounds.to) return false;
    if (!needle) return true;
    const inv = r.sale?.invoiceId?.toLowerCase() ?? "";
    return inv.includes(needle) || r.productName.toLowerCase().includes(needle);
  });
  const rangeTotal = rows.reduce((sum, r) => sum + (amountOf(r) ?? 0), 0);

  // ---- take-return modal ---------------------------------------------------
  // The invoice being returned against, and how many of each line (by sale
  // line id) go back. A line missing from `qtys` returns 0.
  const [invoiceId, setInvoiceId] = useState<string | null>(null);
  const [qtys, setQtys] = useState<Record<string, number>>({});
  const [pick, setPick] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  // ?saleId= preselect. Consumed once per id so re-focusing the tab does not
  // reopen the modal after the cashier closed it. closeModal clears the param,
  // and the effect resets `consumed` once it is gone, so the SAME id pushed
  // again from the sale detail opens again.
  const consumed = useRef<string | null>(null);
  const preselect = useQuery({
    queryKey: ["sale", preselectId],
    queryFn: async () => (await api.request<{ data: SaleRow }>(`/api/sales/${preselectId}`)).data,
    enabled: !!preselectId && !saleById.has(preselectId) && consumed.current !== preselectId,
    retry: false,
  });
  const preselected = preselectId ? (saleById.get(preselectId) ?? preselect.data ?? null) : null;
  useEffect(() => {
    if (!preselectId) {
      consumed.current = null;
      return;
    }
    if (consumed.current === preselectId) return;
    if (!me) return; // session still hydrating
    if (!canReturn) {
      // Nothing to open for a user who cannot record returns; swallow the param.
      consumed.current = preselectId;
      return;
    }
    if (preselected) {
      consumed.current = preselectId;
      setInvoiceId(preselected.invoiceId);
      setQtys(returnable(preselected) > 0 ? { [preselected.id]: 1 } : {});
      setError(returnable(preselected) === 0 ? t("mobile.returns.fullyReturned") : null);
      setOpen(true);
    } else if (preselect.isError) {
      consumed.current = preselectId;
      setInvoiceId(null);
      // Only a 404 means the sale does not exist; offline / timeout / 5xx get
      // their own copy, and the picker underneath stays usable either way.
      const e = preselect.error;
      const notFound = e instanceof ApiError && (e.kind === "notFound" || e.status === 404);
      setError(notFound ? t("mobile.returns.saleNotFound") : errorMessage(e, t("mobile.returns.saleLoadFailed")));
      setOpen(true);
    }
  }, [preselectId, preselected, preselect.isError, preselect.error, me, canReturn]);

  const groups = useMemo(() => groupInvoices(sales.data ?? []), [sales.data]);
  const invoice = useMemo((): InvoiceGroup | null => {
    if (!invoiceId) return null;
    const g = groups.find((x) => x.invoiceId === invoiceId);
    if (g) return g;
    // Preselected line outside the sales window: its invoice is just that line.
    return preselected && preselected.invoiceId === invoiceId ? groupInvoices([preselected])[0]! : null;
  }, [invoiceId, groups, preselected]);
  const chosen = invoice ? invoice.lines.filter((l) => (qtys[l.id] ?? 0) > 0) : [];
  const chosenCount = chosen.reduce((n, l) => n + (qtys[l.id] ?? 0), 0);
  const chosenValue = chosen.reduce((n, l) => n + (qtys[l.id] ?? 0) * l.pricePerUnit, 0);
  const setLineQty = (l: SaleRow, n: number) =>
    setQtys((prev) => ({ ...prev, [l.id]: Math.max(0, Math.min(returnable(l), n)) }));
  const returnWholeInvoice = () => {
    if (!invoice) return;
    const all: Record<string, number> = {};
    for (const l of invoice.lines) if (returnable(l) > 0) all[l.id] = returnable(l);
    setQtys(all);
  };

  const once = useSingleFlight();
  const create = useMutation({
    mutationFn: () =>
      catalog.createReturns(api, {
        items: chosen.map((l) => ({ saleId: l.id, productId: l.productId, returnedQuantity: qtys[l.id]! })),
        reason: reason.trim(),
      }),
    onSuccess: () => {
      closeModal();
      void qc.invalidateQueries({ queryKey: ["returns"] });
      void qc.invalidateQueries({ queryKey: ["sales"] });
      void qc.invalidateQueries({ queryKey: ["sale"] });
      void qc.invalidateQueries({ queryKey: ["products"] });
      void qc.invalidateQueries({ queryKey: ["dashboard"] });
    },
    onError: (e) => setError(errorMessage(e, t("mobile.returns.saveFailed"))),
  });

  function closeModal() {
    setOpen(false);
    setInvoiceId(null);
    setQtys({});
    setPick("");
    setReason("");
    setError(null);
    // Drop ?saleId= so the next push of the same id is a fresh preselect (the
    // effect above resets `consumed` once the param is actually gone — resetting
    // it here would race the still-present param and reopen the modal).
    if (preselectId) router.setParams({ saleId: undefined, invoiceId: undefined });
  }

  const canSubmit = invoice !== null && chosenCount > 0 && reason.trim().length > 0 && !create.isPending;

  const pickNeedle = pick.trim().toLowerCase();
  const pickable = groups
    .filter((g) => g.remaining > 0)
    .filter(
      (g) =>
        !pickNeedle ||
        g.invoiceId.toLowerCase().includes(pickNeedle) ||
        (g.customer ?? "").toLowerCase().includes(pickNeedle) ||
        g.lines.some((l) => l.productName.toLowerCase().includes(pickNeedle)),
    )
    .slice(0, 40);

  const refresh = () => {
    void q.refetch();
    if (open || preselectId) void sales.refetch();
  };

  return (
    <Screen
      title={t("app.returns.title")}
      subtitle={rows.length ? t(`mobile.returns.summary${countForm(rows.length)}`, { n: rows.length, total: money(rangeTotal) }) : undefined}
      onRefresh={refresh}
      refreshing={q.isRefetching || sales.isRefetching}
    >
      <StatCard
        title={t("app.returns.monthLabel")}
        value={monthRows.length}
        icon={ArrowCounterClockwise}
        color="danger"
        subtitle={monthRows.length ? t("mobile.returns.monthTotal", { total: money(monthTotal) }) : undefined}
      />

      {canReturn ? (
        <View testID="returns-take">
          <Button label={t("app.sales.returnModal.title")} onPress={() => setOpen(true)} />
        </View>
      ) : null}

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
        {RANGES().map((r) => (
          <Chip key={r.key} label={r.label} active={range === r.key} onPress={() => setRange(r.key)} />
        ))}
      </ScrollView>

      {range === "custom" ? (
        <View style={styles.custom}>
          <View style={styles.half}>
            <DateField label={t("app.dateRange.from")} value={fromText} onChange={setFromText} max={toDay(new Date())} />
          </View>
          <View style={styles.half}>
            <DateField label={t("app.dateRange.to")} value={toText} onChange={setToText} min={fromText || undefined} max={toDay(new Date())} />
          </View>
        </View>
      ) : null}
      {bounds.invalid ? <Text style={styles.err}>{t("mobile.returns.invalidRange")}</Text> : null}

      <SearchField value={search} onChangeText={setSearch} placeholder={t("mobile.returns.searchPlaceholder")} />

      {sales.isError && !q.isLoading && !q.isError ? (
        <View style={styles.errorBox}>
          <Text style={styles.meta}>{t("mobile.returns.salesLoadFailed")}</Text>
          <Button label={t("app.common.retry")} variant="ghost" onPress={() => void sales.refetch()} />
        </View>
      ) : null}

      {q.isPending && !q.data ? (
        <SkeletonListRow count={5} avatarSize={0} trailingWidth={72} height={72} />
      ) : q.isError ? (
        <View style={styles.errorBox}>
          <Text style={styles.err}>{t("mobile.returns.loadFailed")}</Text>
          <Button label={t("app.common.retry")} variant="ghost" onPress={refresh} />
        </View>
      ) : all.length === 0 ? (
        <EmptyState title={t("mobile.returns.empty")} hint={t("mobile.returns.emptyHint")} />
      ) : rows.length === 0 ? (
        <EmptyState title={t("mobile.returns.noMatch")} />
      ) : (
        <View style={styles.list}>
          {rows.map((r) => {
            const sale = r.sale;
            const amount = amountOf(r);
            return (
              <View key={r.id} style={styles.row} testID="returns-row">
                <View style={styles.head}>
                  <Text numberOfLines={1} style={styles.name} testID="returns-row-name">{r.productName}</Text>
                  {amount !== null ? <Text style={styles.amount}>{money(amount)}</Text> : null}
                </View>
                <MetaLine invoice={sale?.invoiceId} count={r.returnedQuantity} date={r.returnDate} testID="returns-row-invoice" />
                {r.reason ? <Text numberOfLines={2} style={[styles.meta, styles.reason]}>{r.reason}</Text> : null}
              </View>
            );
          })}
        </View>
      )}

      <Sheet
        visible={open}
        onClose={closeModal}
        title={t("app.sales.returnModal.title")}
        size="full"
        testID="returns"
        bodyStyle={styles.modalContent}
        primaryAction={
          invoice
            ? {
                label: chosenCount
                  ? t("mobile.returns.submitN", { n: chosenCount, total: money(chosenValue) })
                  : t("mobile.returns.submit"),
                onPress: () => void once(() => create.mutateAsync()),
                disabled: !canSubmit,
                loading: create.isPending,
                testID: "returns-submit",
              }
            : undefined
        }
        secondaryAction={invoice ? { label: t("app.common.cancel"), onPress: closeModal } : undefined}
      >
        {!invoice ? (
          <>
            {error ? <Text style={styles.err}>{error}</Text> : null}
            <Text style={styles.meta}>{t("mobile.returns.pickInvoice")}</Text>
            <SearchField value={pick} onChangeText={setPick} placeholder={t("mobile.returns.pickSearch")} />
            {sales.isPending && !sales.data ? (
              <SkeletonSelectorRows count={4} avatarSize={0} />
            ) : sales.isError ? (
              <View style={styles.errorBox}>
                <Text style={styles.err}>{t("mobile.returns.salesLoadFailed")}</Text>
                <Button label={t("app.common.retry")} variant="ghost" onPress={() => void sales.refetch()} />
              </View>
            ) : pickable.length === 0 ? (
              <Text style={styles.meta}>{t("mobile.returns.noLines")}</Text>
            ) : (
              pickable.map((g) => (
                <Pressable
                  key={g.invoiceId}
                  style={({ pressed }) => [styles.pick, pressed && styles.pickPressed]}
                  onPress={() => {
                    setInvoiceId(g.invoiceId);
                    setQtys({});
                    setError(null);
                  }}
                  testID="returns-pick-row"
                >
                  <View style={styles.pickBody}>
                    <Text numberOfLines={1} style={styles.pickName}>
                      {g.invoiceId}
                      {g.customer ? ` · ${g.customer}` : ""}
                    </Text>
                    <Text numberOfLines={1} style={styles.meta}>
                      {g.lines.map((l) => `${l.productName} ×${l.quantitySold}`).join("، ")}
                    </Text>
                    {g.date ? <Text style={styles.meta}>{new Date(g.date).toLocaleDateString("ar-EG")}</Text> : null}
                  </View>
                  <ChevronForward size={14} />
                </Pressable>
              ))
            )}
          </>
        ) : (
          <>
            <Pressable
              style={styles.linkHit}
              onPress={() => {
                setInvoiceId(null);
                setQtys({});
                setError(null);
              }}
            >
              <Text style={styles.link}>{t("mobile.returns.changeInvoice")}</Text>
            </Pressable>
            <Text style={styles.pickName} testID="returns-invoice-id">
              {invoice.invoiceId}
              {invoice.customer ? ` · ${invoice.customer}` : ""}
            </Text>
            {invoice.remaining > 0 ? (
              <Button
                label={t("mobile.returns.wholeInvoice")}
                variant="outline"
                onPress={returnWholeInvoice}
                testID="returns-whole-invoice"
              />
            ) : null}
            <Text style={styles.meta}>{t("mobile.returns.pickItems")}</Text>
            {invoice.lines.map((l) => {
              const left = returnable(l);
              const n = qtys[l.id] ?? 0;
              return (
                <View key={l.id} style={[styles.lineRow, left === 0 && styles.lineDone]} testID="returns-line">
                  <View style={styles.pickBody}>
                    <Text numberOfLines={2} style={styles.pickName}>
                      {l.productName}
                    </Text>
                    <Text style={styles.meta}>
                      {t("mobile.returns.lineMeta", {
                        sold: l.quantitySold,
                        price: money(l.pricePerUnit),
                        returned: l.returnedQuantity ?? 0,
                      })}
                    </Text>
                  </View>
                  {left === 0 ? (
                    <Text style={styles.meta}>{t("mobile.returns.lineDone")}</Text>
                  ) : (
                    <View style={styles.stepper}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t("mobile.returns.less")}
                        disabled={n === 0}
                        onPress={() => setLineQty(l, n - 1)}
                        style={[styles.stepBtn, n === 0 && styles.stepBtnOff]}
                      >
                        <Text style={styles.stepText}>−</Text>
                      </Pressable>
                      <Text style={styles.stepValue} testID="returns-line-qty">
                        {n}
                      </Text>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={t("mobile.returns.more")}
                        disabled={n >= left}
                        onPress={() => setLineQty(l, n + 1)}
                        style={[styles.stepBtn, n >= left && styles.stepBtnOff]}
                      >
                        <Text style={styles.stepText}>+</Text>
                      </Pressable>
                    </View>
                  )}
                </View>
              );
            })}
            <Field
              label={t("mobile.common.reason")}
              value={reason}
              onChangeText={setReason}
              maxLength={RETURN_REASON_MAX}
              placeholder={t("mobile.returns.reasonExample")}
              editable={invoice.remaining > 0}
              testID="returns-reason"
            />
            {error ? (
              <Text style={styles.err} testID="returns-error">
                {error}
              </Text>
            ) : null}
          </>
        )}
      </Sheet>
    </Screen>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: "row", gap: spacing.sm, paddingVertical: spacing.xs },
  custom: { flexDirection: "row", gap: spacing.md },
  half: { flex: 1 },
  list: { gap: spacing.md },
  row: {
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
    gap: 4,
    ...elevation.card,
  },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.md },
  name: { flexShrink: 1, fontFamily: fonts.semibold, fontSize: 15, color: colors.text, ...RTL_TEXT },
  amount: { ...RTL_TEXT, fontFamily: fonts.bold, fontSize: 15, color: colors.danger, fontVariant: ["tabular-nums"] },
  meta: { fontFamily: fonts.regular, fontSize: 13, color: colors.textSecondary, ...RTL_TEXT },
  // Wraps rather than clips when the invoice id is long on a narrow phone.
  metaRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: spacing.xs },
  metaInvoice: { flexShrink: 1 },
  // A separator and the piece after it wrap as one unit.
  metaUnit: { flexDirection: "row", alignItems: "center", columnGap: spacing.xs, flexShrink: 0 },
  metaStack: { gap: 2 },
  // A Latin reason ("Test") is an LTR paragraph — left-aligned when the Text
  // is stretched to the card's width. Hugging the content parks the box at
  // the start edge, which under Arabic is the right, like the name above it.
  reason: { alignSelf: "flex-start" },
  errorBox: { alignItems: "center", gap: spacing.sm },
  // Same gutter and card padding as the Returns list behind it.
  modalContent: { gap: spacing.md },
  lineRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
  lineDone: { opacity: 0.5 },
  stepper: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  stepBtn: {
    width: 40,
    height: 40,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  stepBtnOff: { borderColor: colors.border },
  stepText: { fontFamily: fonts.bold, fontSize: 18, color: colors.accent },
  stepValue: { minWidth: 24, textAlign: "center", fontFamily: fonts.bold, fontSize: 16, color: colors.text },
  // Same surface as `row`: the sale line is one card whether it sits on the
  // Returns list or in the picker sheet over it.
  pick: {
    backgroundColor: colors.card,
    padding: spacing.lg,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    ...elevation.card,
  },
  pickPressed: { backgroundColor: colors.accentLight },
  pickBody: { flex: 1, minWidth: 0, gap: 2 },
  pickName: { fontFamily: fonts.semibold, fontSize: 15, color: colors.text, ...RTL_TEXT },
  link: { fontFamily: fonts.medium, fontSize: 14, color: colors.accent, ...RTL_TEXT },
  linkHit: { minHeight: MIN_TOUCH, justifyContent: "center" },
  err: { fontFamily: fonts.medium, fontSize: 14, color: colors.danger, textAlign: "center" },
});
