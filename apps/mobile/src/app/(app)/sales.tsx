import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import { CheckCircleIcon as CheckCircle } from "phosphor-react-native/src/icons/CheckCircle";
import { ClockCounterClockwiseIcon as ClockCounterClockwise } from "phosphor-react-native/src/icons/ClockCounterClockwise";
import { CloudSlashIcon as CloudSlash } from "phosphor-react-native/src/icons/CloudSlash";
import { MinusIcon as Minus } from "phosphor-react-native/src/icons/Minus";
import { PlusIcon as Plus } from "phosphor-react-native/src/icons/Plus";
import { TrashIcon as Trash } from "phosphor-react-native/src/icons/Trash";
import { PencilSimpleIcon as PencilSimple } from "phosphor-react-native/src/icons/PencilSimple";
import { TagIcon as Tag } from "phosphor-react-native/src/icons/Tag";
import { CartLineSheet, OrderDiscountSheet } from "@/components/sales/DiscountSheets";
import { WarningCircleIcon as WarningCircle } from "phosphor-react-native/src/icons/WarningCircle";
import { ApiError, catalog, sales as salesApi } from "@matgary/api-client";
import { calcLineDiscount } from "@matgary/domain";

import { api } from "@/api/client";
import {
  accountsForMethod,
  collectionOptionsFromCart,
  defaultAccountFor,
  isDigitalMethod,
  paymentSummaryOf,
  posPaymentMethods,
  validateTransfer,
  type CartPaymentFields,
  type TransferErrorCode,
} from "@/collections/checkout";
import {
  useCollectionAccess,
  useCollectionAccounts,
  useCollectionSettings,
  useCollectionsFeatures,
} from "@/collections/queries";
import { CollectionBadge } from "@/components/collections/CollectionBadge";
import { TransferPanel } from "@/components/collections/TransferPanel";
import { Screen } from "@/components/layout/Screen";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Chip } from "@/components/ui/Chip";
import { ChevronForward } from "@/components/ui/Chevron";
import { EmptyState } from "@/components/ui/EmptyState";
import { Field } from "@/components/ui/Field";
import { SearchField } from "@/components/ui/SearchField";
import { Segmented } from "@/components/ui/Segmented";
import { ScannerSheet, type ScanTone } from "@/components/scanner/ScannerSheet";
import { ReceiptActions } from "@/components/receipt/ReceiptActions";
import { money } from "@/lib/format";
import { clearMark, mark, measure } from "@/observability/perf";
import { useOffline, useOutbox } from "@/offline";
import { applyLocalDelta } from "@/offline/local-delta-cache";
import { enqueueSale, ensureSaleHandler, isQueueableFailure, type SaleOutboxItem } from "@/offline/sales";
import { alertOriginHeader } from "@/offline/alert-origin";
import type { ReceiptSale } from "@/receipt/html";
import { toReceiptSale } from "@/receipt/share";
import { selectItemCount, selectTotals, useCart } from "@/stores/cart";
import { usePush } from "@/stores/push";
import { useSession } from "@/stores/session";
import { RTL_TEXT } from "@/theme/rtl";
import { MIN_TOUCH, colors, fonts, radius, spacing } from "@/theme/tokens";
import { SkeletonListRow } from "@/components/ui/skeleton";
import { t } from "@/i18n";
import { POS, paidNowRules } from "@/lib/field-rules";
import { NUMBER_TEXT_MAX, numberFieldError, parseNumberField, sanitizeNumberField } from "@/lib/number-field";
import { optionalMobileError } from "@/lib/text-rules";
import { useSingleFlight } from "@/hooks/useSingleFlight";

type Payment = salesApi.PaymentMethod;

/**
 * The card shown after تسجيل الفاتورة. `rowId` is set when the sale went to
 * the outbox instead of the server; the card then follows that row (§6.4:
 * never say "synced" until the engine marks it done).
 */
interface LastSale {
  result: salesApi.CartSaleResult;
  receipt: ReceiptSale;
  rowId: string | null;
  queuedReason: "offline" | "network" | null;
  /** Local wall-clock of the ring — what options.customDate books it under. */
  rungAt: Date;
  /** Customer phone captured on the sale (raw, as the cashier typed it).
   *  Drives the "Send via WhatsApp" action on the success card — null = no
   *  phone was entered → no WhatsApp button. */
  customerPhone: string | null;
}

/** Cart-line trash glyph; sized here so trashBtn can centre it on the card edge. */
const TRASH_ICON = 18;

/**
 * The methods the cart route accepts: today's four, plus `wallet` between
 * InstaPay and card when digital collections are on for the branch (doc 15
 * spec 08 §4.2). Labels come from ONE namespace —
 * app.activityLabels.paymentMethods — the same one the dashboard badge,
 * sales history and the invoice detail read, so a sale is never "كاش" on the
 * POS and "نقدي" on the home screen a minute later.
 */
const PAYMENTS = (collectionsOn: boolean): { key: Payment; label: string }[] =>
  posPaymentMethods(collectionsOn).map((key) => ({
    key,
    label: t(`app.activityLabels.paymentMethods.${key}`),
  }));

/** The first validation error, worded (spec 08 §4.4); shown above the record button. */
const TRANSFER_ERROR_KEY: Record<TransferErrorCode, string> = {
  account_required: "app.collections.pos.accountRequired",
  part_amount_invalid: "app.collections.pos.partAmountInvalid",
  parts_exceed_total: "app.collections.pos.partsExceedTotal",
  too_many_parts: "app.collections.pos.maxParts",
  payer_last4_invalid: "app.collections.pos.payerLast4Invalid",
  reference_invalid: "app.collections.pos.referenceInvalid",
};

/** Arabic counts 1 / 2 / 3–10 / 11+ differently; the dictionary carries One/Two/Few beside the default. */
function countForm(n: number): string {
  return n === 1 ? "One" : n === 2 ? "Two" : n >= 3 && n <= 10 ? "Few" : "";
}

/**
 * The POS — app__sales-pos.png, recomposed per doc 04: the sale comes first,
 * because a cashier opens this screen to take money.
 *
 *   search / recent → tap to add → cart with ± → payment → تسجيل الفاتورة
 *
 * Totals are computed by @matgary/domain's computeCartTotals, the same
 * function the web's SaleForm uses and the server mirrors. The invoice id is
 * minted client-side and doubles as the Idempotency-Key, so a retry after a
 * dropped connection returns the original sale rather than booking a second.
 *
 * Scanning has two entry points that share one resolver (`resolveCode`): the
 * camera ScannerSheet, and a keyboard-wedge scanner typing code+Enter into the
 * search field. Both go to GET /api/v1/products?barcode= rather than the
 * in-memory list, because the server owns the UPC-A/EAN-13 collapsing rule
 * and the branch scope (route.ts comments). The sheet stays open between
 * scans; the toast strip inside it is the cashier's only confirmation, so it
 * names the product.
 */
export default function SalesScreen() {
  const qc = useQueryClient();
  const [query, setQuery] = useState("");
  // The server result (what was booked) plus the receipt built from the cart
  // as it was rung up — gross prices, per-line discounts and brands do not
  // survive `cart.reset()`, and the result alone carries only net line totals.
  const [lastSale, setLastSale] = useState<LastSale | null>(null);
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  // The cart route runs requirePermissionWithBranch("record_sales"); the web
  // hides the form for a user without it, so do the same here rather than
  // letting them build a cart and learn on submit via a 403. `me` unknown
  // (mid-refresh) → do not block; the server is still the authority.
  const permissions = useSession((s) => s.me?.permissions);
  const canRecord = permissions == null || permissions.includes("record_sales");
  const isOwner = useSession((s) => s.me?.isOwner ?? false);
  const canAddProduct = isOwner || (permissions ?? []).includes("manage_catalog");
  // Owners always have manage_inventory; for staff, respect the explicit grant.
  // Used to offer the "Restock" shortcut on out-of-stock search results.
  const canRestock = permissions == null || permissions.includes("manage_inventory");
  // Unit-price override: the server refuses a changed price without it (SEC-06).
  const canEditPrice = isOwner || (permissions ?? []).includes("override_price");
  const [editingLineId, setEditingLineId] = useState<string | null>(null);
  const [orderDiscOpen, setOrderDiscOpen] = useState(false);
  // Read once (not reactive) so the dev-only local notification below can
  // compose seller + branch into the body without re-rendering onSuccess.

  // The outbox handler must exist before a drain looks at a queued sale.
  useEffect(() => {
    ensureSaleHandler();
  }, []);
  // A queued sale's card follows its outbox row: pending → synced / failed.
  const outbox = useOutbox<unknown, salesApi.CartSaleResult>();
  const queuedRow = useMemo(
    () => (lastSale?.rowId ? (outbox.find((r) => r.id === lastSale.rowId) as SaleOutboxItem | undefined) ?? null : null),
    [outbox, lastSale?.rowId],
  );

  const [scannerOpen, setScannerOpen] = useState(false);
  const [scan, setScan] = useState<{ text: string; tone: ScanTone } | null>(null);
  // When resolveCode can't find a product, this holds the scanned/typed code
  // so the "add this product?" Sheet below can show it. Cleared on dismiss or
  // on tap of the primary action.
  const [notFoundCode, setNotFoundCode] = useState<string | null>(null);
  // Deferred-sale partial payment: the amount the customer handed over NOW on
  // an آجل sale. Backend accepts `amountPaidNow` (apps/web/app/api/sales/cart
  // route schema), distributes it proportionally across the lines, and books
  // the remainder as the customer's debt. The reset-on-method-switch effect
  // lives below where `payment` is in scope.
  const [deferredPaidNow, setDeferredPaidNow] = useState("");
  // Customer picker: which customer field has focus, and the debounced text
  // to search with. Suggestions come from /api/v1/customers/suggest (indexed,
  // ≤ 8 rows), fire only after 2 characters and 250 ms of no typing, and are
  // cached per term so retyping the same letters costs no request.
  const [customerField, setCustomerField] = useState<"name" | "phone" | null>(null);
  const [customerTerm, setCustomerTerm] = useState("");
  const [pickedPhone, setPickedPhone] = useState<string | null>(null);
  // Sales channel (migration 0057). Default "store"; the toggle at the top
  // of the screen flips it to "online" for WhatsApp / Instagram / phone
  // orders. State lives in the screen so it persists across multiple sales
  // as long as the Sales tab stays mounted — ring up 5 online orders in a
  // row without re-tapping. The cart body sends it on submit.
  const [salesChannel, setSalesChannel] = useState<"store" | "online">("store");
  // Guards a slow lookup answering after a faster later one.
  const scanSeq = useRef(0);

  const cart = useCart();
  // NOT a zustand selector: selectTotals returns a fresh object every call, and
  // zustand compares selector results with Object.is, so subscribing to it
  // re-renders on every render — "Maximum update depth exceeded" the first time
  // the screen opened. useMemo over the actual inputs is the correct shape.
  const totals = useMemo(
    () => selectTotals(cart),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cart.lines, cart.orderDiscountType, cart.orderDiscountValue],
  );
  const itemCount = useCart(selectItemCount);

  // Digital collections (doc 15 spec 08). The method lives in the cart store:
  // reset() returns it to cash (sticky-chip fix) and offline Edit restores it.
  const features = useCollectionsFeatures();
  const collectionsOn = features.collections;
  const access = useCollectionAccess();
  const shopName = useSession((s) => s.me?.tenant.name ?? "");
  const accountsQ = useCollectionAccounts();
  const settingsQ = useCollectionSettings();
  const payment = cart.paymentMethod;
  // Clear the deferred "paid now" field whenever the cashier switches away
  // from آجل — a cash sale carrying a stale partial-paid value would send a
  // misleading amountPaidNow to the server.
  useEffect(() => {
    if (payment !== "deferred") setDeferredPaidNow("");
  }, [payment]);
  const paymentFields: CartPaymentFields = {
    paymentMethod: cart.paymentMethod,
    collectionAccountId: cart.collectionAccountId,
    payerPhoneLast4: cart.payerPhoneLast4,
    payerReference: cart.payerReference,
    collectionParts: cart.collectionParts,
  };
  const digital = collectionsOn && isDigitalMethod(payment);
  const listedAccounts = useMemo(
    () => accountsForMethod(payment, accountsQ.accounts, accountsQ.branchId),
    [payment, accountsQ.accounts, accountsQ.branchId],
  );
  const requireAccount = settingsQ.data?.collectionsRequireAccount ?? true;
  // Cheap and pure: recomputed every render (a manual memo over the cart's
  // fields only fought the React Compiler).
  const validation = validateTransfer(paymentFields, {
    total: totals.afterOrderDiscount,
    collectionsOn,
    requireAccount,
    accounts: accountsQ.state === "unknown" ? null : listedAccounts,
  });
  // آجل "paid now": the shared parser (the old [^\d.] strip deleted Arabic
  // digits → 0 and read "12,5" as 125). More than the total is an inline
  // error now instead of a silent clamp; the body below still clamps, which
  // is a no-op for every value this accepts.
  const paidNowR =
    payment === "deferred"
      ? parseNumberField(deferredPaidNow, paidNowRules(totals.afterOrderDiscount))
      : ({ ok: true, value: null } as const);
  const paidNowTyped = paidNowR.ok ? (paidNowR.value ?? 0) : 0;
  const paidNowError = numberFieldError(paidNowR, t);
  // The server silently drops an invalid customer phone (offline-queue
  // compatibility, undefined rule 13): say so before the sale is booked.
  const customerPhoneError = optionalMobileError(cart.customerPhone, t);
  const pickMethod = (m: Payment) =>
    cart.setPaymentMethod(m, defaultAccountFor(m, accountsQ.accounts, accountsQ.branchId));
  // The feature went off (flag, branch switch) while `wallet` was picked:
  // the chip is gone, so the method must not linger (§4.2 item 10).
  useEffect(() => {
    if (!collectionsOn && payment === "wallet") cart.setPaymentMethod("cash", null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collectionsOn, payment]);
  // Accounts arrived after the chip was tapped (first load): preselect then.
  useEffect(() => {
    if (!digital || cart.collectionAccountId || cart.collectionParts.length > 0) return;
    const d = defaultAccountFor(payment, accountsQ.accounts, accountsQ.branchId);
    if (d) cart.setCollectionAccount(d);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [digital, accountsQ.accounts]);

  const online = useOffline((st) => st.online);
  useEffect(() => {
    const raw = customerField === "name" ? cart.customerName : customerField === "phone" ? cart.customerPhone : "";
    const id = setTimeout(() => setCustomerTerm(raw.trim()), 250);
    return () => clearTimeout(id);
  }, [customerField, cart.customerName, cart.customerPhone]);
  const customerSuggest = useQuery({
    queryKey: ["customer-suggest", customerTerm],
    queryFn: () => catalog.suggestCustomers(api, customerTerm),
    enabled: online && customerField !== null && customerTerm.length >= 2 && pickedPhone === null,
    staleTime: 60_000,
    gcTime: 5 * 60_000,
  });
  const suggestions = customerField !== null && pickedPhone === null ? customerSuggest.data ?? [] : [];

  const products = useQuery({
    queryKey: ["products"],
    queryFn: () => catalog.listProducts(api),
  });
  // Only the newest distinct products sold, not 60 days of sale lines
  // (audit 2026-12, M1). The "sales" root keeps it in the offline snapshot
  // and in every invalidateQueries({ queryKey: ["sales"] }) after a sale.
  const recentSales = useQuery({
    queryKey: ["sales", "recent-products"],
    queryFn: () => catalog.listRecentlySoldProducts(api),
  });

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return (products.data ?? [])
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          (p.sku ?? "").toLowerCase().includes(q) ||
          (p.barcode ?? "").toLowerCase().includes(q),
      )
      .slice(0, 8);
  }, [products.data, query]);

  // "منتجات حديثة" — the last distinct products actually sold, which is what a
  // cashier reaches for most often.
  const recent = useMemo(() => {
    const byId = new Map((products.data ?? []).map((p) => [p.id, p]));
    const seen = new Set<string>();
    const out = [];
    for (const l of recentSales.data ?? []) {
      if (seen.has(l.productId)) continue;
      const p = byId.get(l.productId);
      if (!p) continue;
      seen.add(l.productId);
      out.push(p);
      if (out.length >= 5) break;
    }
    return out;
  }, [products.data, recentSales.data]);

  const once = useSingleFlight();
  const checkout = useMutation({
    // TanStack pauses an "online"-mode mutation while onlineManager says
    // offline (app/_layout.tsx feeds it NetInfo) — the spinner would sit
    // there until the radio came back, which is the one thing an offline
    // POS must never do. This mutation handles offline itself (it enqueues),
    // so it must always run.
    networkMode: "always",
    mutationFn: async (): Promise<LastSale> => {
      // Snapshot before the request: the cart may be edited while it is in
      // flight and is reset on success, and the receipt must show what was
      // actually sent.
      const byId = new Map((products.data ?? []).map((p) => [p.id, p]));
      const rungAt = new Date();
      // Payment snapshot too: the store resets on success.
      const paySnapshot: CartPaymentFields = { ...paymentFields };
      const isDigital = collectionsOn && isDigitalMethod(paySnapshot.paymentMethod);
      // The receipt prints the method + the receiving accounts' ASCII masks
      // (never a status; doc 15 spec 13 §4.15 / ARCH CR 6 hand-off to 08).
      const payIds = isDigital ? paymentSummaryOf(collectionOptionsFromCart(paySnapshot, 0, true)).collectionAccountIds : [];
      const accountMasks = payIds
        .map((id) => accountsQ.accounts?.find((a) => a.id === id)?.mask)
        .filter((m): m is string => typeof m === "string" && m.length > 0);
      // آجل: what the customer paid now, clamped exactly as the request body
      // below clamps it, so the receipt prints PAID + ON ACCOUNT (the
      // remaining debt) instead of only the total.
      const deferredPaid =
        paySnapshot.paymentMethod === "deferred"
          ? Math.max(0, Math.min(paidNowTyped, totals.afterOrderDiscount))
          : undefined;
      const receiptExtra = {
        ...(accountMasks.length > 0 ? { accountMasks } : {}),
        ...(deferredPaid !== undefined ? { amountPaid: deferredPaid } : {}),
      };
      const snapshot = {
        lines: cart.lines.map((l) => ({ ...l, brand: byId.get(l.productId)?.brand ?? null })),
        orderDiscountType: cart.orderDiscountType,
        orderDiscountValue: cart.orderDiscountValue,
      };
      // One body for both paths (live POST and outbox) — byte-identical, so
      // a replay under the same Idempotency-Key is a replay, not a new sale.
      const body = salesApi.buildCartSaleBody(
        snapshot.lines.map((l) => ({
          productId: l.productId,
          quantity: l.quantity,
          pricePerUnit: l.pricePerUnit,
          ...(l.lineDiscountValue > 0
            ? { lineDiscountType: l.lineDiscountType, lineDiscountValue: l.lineDiscountValue }
            : {}),
        })),
        {
          paymentMethod: paySnapshot.paymentMethod,
          // Account / payer hints / parts — nothing for a non-digital method
          // or with the feature off (spec 08 §4.3).
          ...collectionOptionsFromCart(paySnapshot, totals.afterOrderDiscount, collectionsOn),
          invoiceId: cart.invoiceId,
          // Book it under the moment it was rung, not the moment it drains:
          // a sale rung offline at 22:00 and synced at 09:00 belongs to
          // yesterday's reports, digest and shift — the day on the receipt.
          customDate: rungAt.toISOString(),
          channel: salesChannel,
          ...(cart.customerName.trim() ? { customerName: cart.customerName.trim() } : {}),
          ...(cart.customerPhone.trim() ? { customerPhone: cart.customerPhone.trim() } : {}),
          ...(cart.note.trim() ? { note: cart.note.trim() } : {}),
          ...(cart.orderDiscountValue > 0
            ? { orderDiscountType: cart.orderDiscountType, orderDiscountValue: cart.orderDiscountValue }
            : {}),
          // Deferred-sale partial payment. Only sent on آجل; clamped against
          // the resolved total so a typo (customer owed 1000, typed 10000)
          // can't accidentally credit extra. 0 or absent → full balance goes
          // to the customer's debt, which is the old behaviour.
          ...((() => {
            if (paySnapshot.paymentMethod !== "deferred") return {};
            const typed = paidNowTyped;
            const total = totals.afterOrderDiscount;
            const clamped = Math.max(0, Math.min(typed, total));
            return clamped > 0 ? { amountPaidNow: clamped } : {};
          })()),
        },
      );
      // What the receipt shows while the server has not answered: the same
      // totals the server will book (computeCartTotals mirrors the route).
      const localResult: salesApi.CartSaleResult = {
        invoiceId: cart.invoiceId,
        saleIds: [],
        lines: snapshot.lines.map((l) => ({
          productId: l.productId,
          productName: l.name,
          quantity: l.quantity,
          lineTotal: l.quantity * l.pricePerUnit - calcLineDiscount(l.quantity, l.pricePerUnit, l.lineDiscountType, l.lineDiscountValue),
        })),
        total: totals.afterOrderDiscount,
        paymentMethod: paySnapshot.paymentMethod,
        channel: salesChannel,
        customerName: body.options.customerName ?? null,
        customerPhone: body.options.customerPhone ?? null,
        note: body.options.note ?? null,
        // A queued digital sale shows "awaiting confirmation" at once; the
        // drained row's server answer replaces it (null = feature off there).
        collectionStatus: isDigital ? "pending" : null,
      };
      // Product names ride along in the outbox row (client-only sidecar) so the
      // sync screen can list the lines and Edit can rebuild the cart offline.
      const names = Object.fromEntries(snapshot.lines.map((l) => [l.productId, l.name]));
      // So does the catalogue's `updatedAt` per product, as the POS saw it at
      // ring time (the wire sends it; the api-client Product type does not
      // declare it yet). localDelta keeps this sale's decrement only while the
      // server still reports the same stamp (§6.5 server wins) — two server
      // strings compared, never the device clock against the server's.
      const catalogUpdatedAt: Record<string, string> = Object.fromEntries(
        snapshot.lines.flatMap((l) => {
          const product: unknown = byId.get(l.productId);
          const at = typeof product === "object" && product !== null ? (product as { updatedAt?: unknown }).updatedAt : undefined;
          return typeof at === "string" && at ? [[l.productId, at] as const] : [];
        }),
      );
      const customerPhoneSnapshot = body.options.customerPhone ?? null;
      const queued = (reason: "offline" | "network"): LastSale => ({
        result: localResult,
        receipt: toReceiptSale(snapshot, localResult, receiptExtra),
        rowId: enqueueSale(body, cart.invoiceId, names, catalogUpdatedAt),
        queuedReason: reason,
        rungAt,
        customerPhone: customerPhoneSnapshot,
      });

      // Known offline: do not even try — queue, and the cashier keeps selling.
      if (!useOffline.getState().online) return queued("offline");

      try {
        // X-Alert-Origin (doc 16 §2): this phone rang the sale, so the server
        // keeps its cha-ching off this device; everyone else's rings.
        const result = await salesApi.sendCartSale(
          api,
          body,
          cart.invoiceId,
          alertOriginHeader(usePush.getState().token),
        );
        return {
          result,
          receipt: toReceiptSale(snapshot, result, receiptExtra),
          rowId: null,
          queuedReason: null,
          rungAt,
          customerPhone: customerPhoneSnapshot,
        };
      } catch (e) {
        // Never reached the server / server failed: the outbox owns it from
        // here under the SAME key, so a half-sent sale cannot double-post.
        // Auth walls and terminal 4xx are shown, never queued.
        if (isQueueableFailure(e)) return queued("network");
        throw e;
      }
    },
    onSuccess: (sale) => {
      setLastSale(sale);
      setError(null);
      cart.reset();
      setQuery("");

      // No local chime here: the server's sale.alert push already reaches the
      // recording device too (v2, 2026-10-25), so ringing locally as well made
      // the selling phone ring twice for one sale.

      // Queued (not booked): subtract the rung units from the cached catalogue
      // NOW (localDelta, §6.5) so the next chip tap — and the cart's stock cap —
      // sees what is really left on the shelf. The server's answer replaces
      // it once the row lands.
      if (sale.rowId) applyLocalDelta(qc);
      // Stock moved and the dashboard's numbers are stale — everything that
      // reads either must refetch. (A queued sale invalidates too: cheap, and
      // it means the caches are fresh the moment the drain lands it.)
      void qc.invalidateQueries({ queryKey: ["products"] });
      void qc.invalidateQueries({ queryKey: ["sales"] });
      void qc.invalidateQueries({ queryKey: ["dashboard"] });
      void qc.invalidateQueries({ queryKey: ["insights-overview"] });
      void qc.invalidateQueries({ queryKey: ["collections"] });
      void qc.invalidateQueries({ queryKey: ["collection-summary"] });
    },
    onError: (e) => {
      clearMark("pos.checkout-tap");
      setError(messageFor(e));
    },
  });

  // §10.3 "checkout tap → receipt screen" (≤ 150 ms offline, ≤ 800 ms online):
  // closed here, after the commit that put the receipt card on screen, not in
  // onSuccess (which runs before React has rendered it). `queued` tells the
  // two budgets apart: a queued sale never left the device.
  useEffect(() => {
    if (!lastSale) return;
    measure("pos.checkout-receipt", "pos.checkout-tap", {
      consume: true,
      attributes: { queued: lastSale.rowId != null },
    });
  }, [lastSale]);

  // The queued row landed: prefer the server's own lines / total on the card.
  const shownResult = queuedRow?.status === "done" && queuedRow.response ? queuedRow.response : lastSale?.result ?? null;
  // "removed": the row was queued but is no longer in the outbox — the cashier
  // discarded or edited it on /sync (tabs stay mounted), or the tenant scope
  // changed. Never show that as "pending": nothing is going to sync it.
  const rowGone = lastSale?.rowId != null && !queuedRow;
  const syncState: "synced" | "pending" | "failed" | "removed" | null = !lastSale
    ? null
    : lastSale.rowId == null || queuedRow?.status === "done"
      ? "synced"
      : rowGone
        ? "removed"
        : queuedRow?.status === "failed"
          ? "failed"
          : "pending";

  const canCheckout =
    canRecord &&
    cart.lines.length > 0 &&
    !checkout.isPending &&
    validation.ok &&
    paidNowR.ok &&
    customerPhoneError === null;
  const firstTransferError = validation.errors[0] ? t(TRANSFER_ERROR_KEY[validation.errors[0]]) : null;

  const resolveCode = useCallback(
    async (raw: string) => {
      const code = raw.trim();
      if (!code) return;
      const seq = ++scanSeq.current;
      setScan({ text: t("app.ui.scanner.detected", { code }), tone: "info" });
      let result: catalog.BarcodeLookup;
      try {
        result = await catalog.findProductByBarcode(api, code);
      } catch (e) {
        // Staleness first: in continuous mode a failed lookup for scan A must
        // not wipe the start mark scan B has already stamped.
        if (seq !== scanSeq.current) return;
        clearMark("pos.scan-decoded");
        setScan({ text: messageFor(e), tone: "error" });
        return;
      }
      if (seq !== scanSeq.current) return;
      const p = result.product;
      if (!p) {
        clearMark("pos.scan-decoded");
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
        // v2 UX (2026-10-31): instead of a dead-end error toast, open a sheet
        // offering to add the product. The barcode is handed off to
        // /add-product?sku=<code>&at=<nonce> (the Add Product screen already
        // reads `sku` to seed the Barcode field — see its header comment).
        setNotFoundCode(code);
        setScan(null);
        return;
      }
      if (p.quantity <= 0) {
        clearMark("pos.scan-decoded");
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
        setScan({ text: `${p.name} — ${t("app.sales.form.productSearch.scannedOutOfStock")}`, tone: "error" });
        return;
      }
      // Read the store directly: this callback outlives the render it was
      // created in, and the sheet fires it once per item.
      const store = useCart.getState();
      const already = store.lines.some((l) => l.productId === p.id);
      store.add(p);
      // §10.3 "scan → line added to cart" (≤ 150 ms). The start is stamped by
      // ScannerSheet on a CAMERA decode only; a typed code (the sheet's manual
      // field or the search box) has none, so this is a no-op for that path.
      // Consumed: one line per scan.
      measure("pos.scan-to-cart", "pos.scan-decoded", { consume: true });
      setScan({
        text: already
          ? t("app.sales.form.productSearch.scannedIncremented", { name: p.name })
          : t("app.sales.form.productSearch.scannedAdded", { name: p.name }),
        tone: "success",
      });
    },
    [],
  );

  return (
    <Screen
      title={t("app.shell.primary.sales")}
      onRefresh={() => void products.refetch()}
      refreshing={products.isRefetching}
    >
      {/* Doc 02 §1.1 row 2: the ledger is its own screen (sales/history). */}
      <Pressable
        accessibilityRole="button"
        onPress={() => router.push("/sales/history")}
        style={({ pressed }) => [styles.historyRow, pressed && styles.historyRowPressed]}
        testID="pos-open-history"
      >
        <View style={styles.historyIcon}>
          <ClockCounterClockwise size={20} color={colors.accent} />
        </View>
        <View style={styles.historyText}>
          <Text style={styles.historyTitle}>{t("mobile.salesHistory.title")}</Text>
          <Text style={styles.historyHint} numberOfLines={1}>{t("mobile.salesHistory.entryHint")}</Text>
        </View>
        <ChevronForward size={16} color={colors.textSecondary} />
      </Pressable>

      {lastSale && shownResult ? (
        <Card>
          <View style={styles.successHead} testID="pos-sale-result">
            {syncState === "synced" ? (
              <CheckCircle size={28} color={colors.success} weight="fill" />
            ) : syncState === "failed" ? (
              <WarningCircle size={28} color={colors.danger} weight="fill" />
            ) : syncState === "removed" ? (
              <Trash size={28} color={colors.textSecondary} weight="fill" />
            ) : (
              <CloudSlash size={28} color={colors.warningStrong} weight="fill" />
            )}
            <Text
              style={[
                styles.successTitle,
                syncState === "pending" && styles.successTitlePending,
                syncState === "failed" && styles.successTitleFailed,
                syncState === "removed" && styles.successTitleRemoved,
              ]}
            >
              {syncState === "synced"
                ? t("app.sales.toast.saleSuccess")
                : syncState === "removed"
                  ? t("mobile.pos.removedBadge")
                  : t("mobile.pos.queuedTitle")}
            </Text>
          </View>
          <View style={styles.successMeta}>
            <Text style={styles.successInvoice}>{shownResult.invoiceId}</Text>
            {syncState === "pending" ? (
              <View testID="pos-sync-pending">
                <Badge label={t("mobile.pos.queuedBadge")} variant="lowstock" />
              </View>
            ) : syncState === "failed" ? (
              <View testID="pos-sync-failed">
                <Badge label={t("mobile.pos.syncFailedBadge")} variant="outofstock" />
              </View>
            ) : syncState === "removed" ? (
              <Badge label={t("mobile.pos.removedBadge")} variant="neutral" />
            ) : lastSale.rowId ? (
              <View testID="pos-sync-synced">
                <Badge label={t("mobile.pos.syncedBadge")} variant="success" />
              </View>
            ) : null}
          </View>
          {syncState === "pending" ? (
            <>
              <Text style={styles.successHint}>
                {lastSale.queuedReason === "network" ? t("mobile.pos.queuedNetworkHint") : t("mobile.pos.queuedHint")}
              </Text>
              <Text style={styles.successHint}>{t("mobile.pos.rungAt", { when: localTime(lastSale.rungAt) })}</Text>
            </>
          ) : null}
          {syncState === "removed" ? <Text style={styles.successHint}>{t("mobile.pos.removedHint")}</Text> : null}
          {shownResult.collectionStatus ? (
            <View style={styles.collectionResult}>
              <View testID="pos-collection-badge" collapsable={false}>
                <CollectionBadge status={shownResult.collectionStatus} />
              </View>
              <Text style={[styles.successHint, styles.collectionHint]}>{t("app.collections.pos.resultHint")}</Text>
            </View>
          ) : null}
          {syncState === "failed" ? (
            <Pressable onPress={() => router.push("/sync")} hitSlop={8}>
              <Text style={[styles.successHint, styles.successHintDanger]}>
                {t("mobile.pos.syncFailedHint")} {t("mobile.pos.openSync")}
              </Text>
            </Pressable>
          ) : null}
          <View style={styles.receipt} testID="pos-receipt">
            {/* The server's line summary (CartSaleLineSummary) carries no
                productId — only the locally built result does — so keying on
                it alone left every server-answered row keyless (the LogBox
                "unique key" warning on this screen). One sale id per line, in
                line order, is the server's own handle; the index closes the
                last gap. */}
            {shownResult.lines.map((l, i) => (
              <View
                key={l.productId ?? shownResult.saleIds[i] ?? `line-${i}`}
                style={styles.receiptRow}
              >
                <Text numberOfLines={1} style={styles.receiptName}>
                  {l.productName} ×{l.quantity}
                </Text>
                <Text style={styles.receiptAmt}>{money(l.lineTotal)}</Text>
              </View>
            ))}
            <View style={[styles.receiptRow, styles.receiptTotal]}>
              <Text style={styles.receiptTotalLabel}>{t("app.sales.table.col.total")}</Text>
              <Text style={styles.receiptTotalAmt}>{money(shownResult.total)}</Text>
            </View>
          </View>
          <ReceiptActions sale={lastSale.receipt} customerPhone={lastSale.customerPhone} />
          <Button label={t("app.notificationSettings.events.sale.created.title")} onPress={() => setLastSale(null)} />
        </Card>
      ) : null}

      {!canRecord ? (
        <Card>
          <View style={styles.successHead}>
            <WarningCircle size={24} color={colors.danger} weight="fill" />
            <Text style={[styles.successTitle, styles.successTitleFailed]}>{t("mobile.pos.noPermission")}</Text>
          </View>
          <Text style={styles.successHint}>{t("mobile.pos.noPermissionHint")}</Text>
        </Card>
      ) : null}

      {canRecord ? (
      <Card title={t("app.sales.form.title")}>
        {/* Sales channel toggle (migration 0057). Sits at the very top so a
            cashier switching to Online for a WhatsApp order sees it before
            anything else; survives across sales so a run of online orders
            doesn't need re-tapping. */}
        <Text style={styles.label}>{t("mobile.pos.channelLabel")}</Text>
        <Segmented
          items={[
            { key: "store", label: t("mobile.pos.channelStore") },
            { key: "online", label: t("mobile.pos.channelOnline") },
          ]}
          value={salesChannel}
          onChange={(v) => setSalesChannel(v as "store" | "online")}
        />
        <Text style={styles.label}>{t("app.sales.form.productSearch.label")}</Text>
        <SearchField
          testID="pos-search"
          value={query}
          onChangeText={(v) => {
            setQuery(v);
            if (scan) setScan(null);
          }}
          placeholder={t("app.sales.form.productSearch.placeholder")}
          onPressScan={() => {
            setScan(null);
            setScannerOpen(true);
          }}
          onSubmitEditing={(v) => {
            // Keyboard-wedge scanner: the code arrives as typed text + Enter.
            if (!v.trim()) return;
            setQuery("");
            void resolveCode(v);
          }}
        />
        {scan && !scannerOpen ? (
          <View
            style={[
              styles.scanStrip,
              scan.tone === "success" && styles.scanStripSuccess,
              scan.tone === "error" && styles.scanStripError,
            ]}
            accessibilityLiveRegion="polite"
          >
            <Text
              numberOfLines={2}
              style={[
                styles.scanStripText,
                scan.tone === "success" && styles.scanStripTextSuccess,
                scan.tone === "error" && styles.scanStripTextError,
              ]}
            >
              {scan.text}
            </Text>
          </View>
        ) : null}

        {query.trim() ? (
          matches.length ? (
            <View style={styles.results}>
              {matches.map((p) => {
                const out = p.quantity <= 0;
                // Out-of-stock rows used to be disabled — the shopkeeper tapped
                // "Anna Fayrouz", nothing happened, and they had to find the
                // product in the Inventory tab. Now the row stays tappable for
                // anyone who may restock: the tap routes to /inventory/<id>
                // (inline ± adjust) with a clear "Restock" chip so the intent
                // is unambiguous. Cashiers without manage_inventory keep the
                // disabled dim row so they don't open a screen they can't act on.
                return (
                  <Pressable
                    key={p.id}
                    style={[styles.result, out && styles.resultOut]}
                    disabled={out && !canRestock}
                    onPress={() => {
                      if (out) {
                        if (canRestock) router.push(`/inventory/${encodeURIComponent(p.id)}`);
                        return;
                      }
                      cart.add(p);
                      setQuery("");
                    }}
                    accessibilityRole="button"
                    accessibilityLabel={
                      out
                        ? t("mobile.pos.restockHint", { name: p.name })
                        : p.name
                    }
                  >
                    <View style={styles.resultText}>
                      <Text numberOfLines={1} style={styles.resultName}>
                        {p.name}
                      </Text>
                      <Text style={styles.resultStock}>
                        {out ? t("mobile.common.notAvailable") : t("mobile.pos.available", { n: p.quantity })}
                      </Text>
                    </View>
                    {out && canRestock ? (
                      <View style={styles.restockChip}>
                        <Plus size={14} color={colors.accent} />
                        <Text style={styles.restockChipText}>{t("mobile.pos.restock")}</Text>
                      </View>
                    ) : (
                      <Text style={styles.resultPrice}>{money(p.price)}</Text>
                    )}
                  </Pressable>
                );
              })}
            </View>
          ) : (
            <Text style={styles.muted}>{t("app.sales.form.productSearch.noMatch")}</Text>
          )
        ) : recent.length ? (
          <>
            <Text style={[styles.label, styles.recentLabel]}>{t("app.sales.form.recentLabel")}</Text>
            <View style={styles.pillRow}>
              {recent.map((p) => (
                <Pressable
                  key={p.id}
                  style={styles.pill}
                  testID="pos-recent-chip"
                  onPress={() => cart.add(p)}
                  accessibilityRole="button"
                  accessibilityLabel={p.name}
                >
                  <Text numberOfLines={1} style={styles.pillText}>
                    {p.name}
                  </Text>
                </Pressable>
              ))}
            </View>
          </>
        ) : null}
      </Card>
      ) : null}

      {canRecord && cart.lines.length === 0 && !lastSale ? (
        products.isSuccess && products.data.length === 0 ? (
          // A brand-new store has nothing to sell yet: send them to add the
          // first product (which itself leads to adding the first category).
          <View style={styles.firstProduct}>
            <EmptyState
              title={t("mobile.pos.noProductsTitle")}
              hint={canAddProduct ? t("mobile.pos.noProductsHint") : t("mobile.pos.noProductsAskOwner")}
            />
            {canAddProduct ? (
              <Button
                testID="sales-add-first-product"
                label={t("mobile.pos.addFirstProduct")}
                onPress={() => router.push("/add-product")}
              />
            ) : null}
          </View>
        ) : (
          <EmptyState title={t("mobile.pos.cartEmpty")} hint={t("mobile.pos.emptyCartHint")} />
        )
      ) : null}

      {canRecord && cart.lines.length > 0 ? (
        <Card title={t(`mobile.pos.itemsInCart${countForm(itemCount)}`, { n: itemCount })}>
          <View style={styles.cartList}>
            {cart.lines.map((l) => (
              <View key={l.productId} style={styles.cartRow}>
                {/* Two rows per line: the name gets the full width (a cashier
                    must be able to read "Casio Edifice EFR-…" in full), the
                    stepper and the line total share the row beneath. */}
                <View style={styles.cartHead}>
                  <View style={styles.cartText}>
                    <Text numberOfLines={2} style={styles.cartName}>
                      {l.name}
                    </Text>
                    {/* Tap the price to change it (override_price) or discount the line. */}
                    <Pressable
                      onPress={() => setEditingLineId(l.productId)}
                      style={styles.unitBtn}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel={t("mobile.pos.discount.lineTitle")}
                      testID={`pos-line-edit-${l.productId}`}
                    >
                      <PencilSimple size={13} color={colors.accent} />
                      <Text style={styles.unitBtnText}>
                        {money(l.pricePerUnit)} × {l.quantity}
                      </Text>
                      {l.catalogPrice != null && l.catalogPrice !== l.pricePerUnit ? (
                        <Text style={styles.unitStrike}>{money(l.catalogPrice)}</Text>
                      ) : null}
                    </Pressable>
                  </View>
                  <Pressable
                    onPress={() => cart.remove(l.productId)}
                    style={styles.trashBtn}
                    accessibilityRole="button"
                    accessibilityLabel={t("app.sales.void.confirm")}
                  >
                    <Trash size={TRASH_ICON} color={colors.textSecondary} />
                  </Pressable>
                </View>
                <View style={styles.cartControls}>
                  <View style={styles.qty}>
                    <Pressable
                      style={styles.qtyBtn}
                      hitSlop={4}
                      onPress={() => cart.setQuantity(l.productId, l.quantity - 1)}
                      accessibilityRole="button"
                      accessibilityLabel={t("mobile.common.decrease")}
                    >
                      <Minus size={16} color={colors.accent} weight="bold" />
                    </Pressable>
                    <Text style={styles.qtyValue}>{l.quantity}</Text>
                    <Pressable
                      style={[styles.qtyBtn, l.quantity >= l.available && styles.qtyBtnDisabled]}
                      hitSlop={4}
                      disabled={l.quantity >= l.available}
                      onPress={() => cart.setQuantity(l.productId, l.quantity + 1)}
                      accessibilityRole="button"
                      accessibilityLabel={t("mobile.common.increase")}
                    >
                      <Plus size={16} color={colors.accent} weight="bold" />
                    </Pressable>
                  </View>
                  <View style={styles.lineTotalCol}>
                    {l.lineDiscountValue > 0 ? (
                      <Text style={styles.discBadge}>
                        {l.lineDiscountType === "percentage"
                          ? t("mobile.pos.discount.badgePercent", { n: l.lineDiscountValue })
                          : t("mobile.pos.discount.badgeAmount", { amount: money(l.lineDiscountValue) })}
                      </Text>
                    ) : null}
                    <Text style={styles.cartTotal}>
                      {money(
                        l.quantity * l.pricePerUnit -
                          calcLineDiscount(l.quantity, l.pricePerUnit, l.lineDiscountType, l.lineDiscountValue),
                      )}
                    </Text>
                  </View>
                </View>
              </View>
            ))}
          </View>

          <Button
            label={
              cart.orderDiscountValue > 0
                ? t("mobile.pos.discount.editOrder")
                : t("mobile.pos.discount.addOrder")
            }
            icon={Tag}
            variant="outline"
            onPress={() => setOrderDiscOpen(true)}
            style={styles.orderDiscBtn}
            testID="pos-order-discount"
          />
          <View style={styles.totals} testID="pos-cart-totals">
            <TotalRow label={t("app.sales.form.totals.subtotal")} value={money(totals.subtotalGross)} />
            {totals.lineDiscountTotal > 0 ? (
              <TotalRow label={t("app.sales.form.totals.lineDiscounts")} value={`- ${money(totals.lineDiscountTotal)}`} />
            ) : null}
            {totals.orderDiscount > 0 ? (
              <TotalRow label={t("app.sales.form.totals.orderDiscount")} value={`- ${money(totals.orderDiscount)}`} />
            ) : null}
            <TotalRow label={t("app.sales.table.col.total")} value={money(totals.afterOrderDiscount)} strong />
          </View>

          <Text style={styles.label}>{t("app.sales.form.payment.label")}</Text>
          <View style={styles.pillRow}>
            {PAYMENTS(collectionsOn).map((p) => (
              <Chip
                key={p.key}
                label={p.label}
                active={payment === p.key}
                onPress={() => pickMethod(p.key)}
                testID={`pos-pay-${p.key}`}
              />
            ))}
          </View>
          {payment === "deferred" ? (
            <View style={{ gap: spacing.sm }}>
              <Text style={styles.muted}>
                {t("app.sales.form.payment.deferredNote")}
              </Text>
              <Field
                label={t("app.sales.form.payment.partialPaidNow")}
                testID="pos-paid-now"
                value={deferredPaidNow}
                onChangeText={(v) => setDeferredPaidNow(sanitizeNumberField(v, { kind: "money" }))}
                keyboardType="decimal-pad"
                maxLength={NUMBER_TEXT_MAX}
                autoCorrect={false}
                ltr
                placeholder="0"
                error={paidNowError}
              />
              {(() => {
                // Over the total is the inline TOO_LARGE error above (the old
                // warning pointed at a key that does not exist).
                const typed = paidNowTyped;
                const total = totals.afterOrderDiscount;
                if (typed > 0 && typed < total) {
                  return (
                    <Text style={styles.muted}>
                      {t("app.sales.form.payment.partialBalanceLabel")}: {money(total - typed)}
                    </Text>
                  );
                }
                return null;
              })()}
            </View>
          ) : null}
          {digital && isDigitalMethod(payment) ? (
            <>
              <Text style={styles.muted}>{t("app.sales.form.payment.transferNote")}</Text>
              <TransferPanel
                method={payment}
                total={totals.afterOrderDiscount}
                accounts={listedAccounts}
                accountsState={accountsQ.state}
                loading={accountsQ.isLoading}
                requireAccount={requireAccount}
                canManageAccounts={access.canManage}
                value={paymentFields}
                onChange={cart.setPayment}
                customerPhone={cart.customerPhone}
                shopName={shopName}
                defaultAccountId={defaultAccountFor(payment, accountsQ.accounts, accountsQ.branchId)}
                validation={validation}
              />
            </>
          ) : null}

          <View style={styles.customer}>
            <Field
              testID="pos-customer-name"
              label={t("app.sales.form.customer.nameLabel")}
              value={cart.customerName}
              onChangeText={(v) => {
                setPickedPhone(null);
                cart.setCustomer(v, cart.customerPhone);
              }}
              onFocus={() => setCustomerField("name")}
              onBlur={() => setCustomerField((f) => (f === "name" ? null : f))}
              maxLength={POS.CUSTOMER_NAME_MAX}
              placeholder={t("mobile.pos.customerSearchHint")}
            />
            {customerField === "name" && suggestions.length ? (
              <CustomerSuggestions
                rows={suggestions}
                onPick={(c) => {
                  setPickedPhone(c.phone);
                  cart.setCustomer(c.name ?? cart.customerName, c.phone);
                  setCustomerField(null);
                }}
              />
            ) : null}
            <Field
              testID="pos-customer-phone"
              label={t("app.sales.form.customer.phoneLabel")}
              value={cart.customerPhone}
              onChangeText={(v) => {
                setPickedPhone(null);
                cart.setCustomer(cart.customerName, v);
              }}
              onFocus={() => setCustomerField("phone")}
              onBlur={() => setCustomerField((f) => (f === "phone" ? null : f))}
              keyboardType="phone-pad"
              textContentType="telephoneNumber"
              autoComplete="tel"
              maxLength={POS.CUSTOMER_PHONE_MAX}
              ltr
              error={customerPhoneError}
              placeholder={t("app.sales.form.customer.phonePlaceholder")}
            />
            {customerField === "phone" && suggestions.length ? (
              <CustomerSuggestions
                rows={suggestions}
                onPick={(c) => {
                  setPickedPhone(c.phone);
                  cart.setCustomer(c.name ?? cart.customerName, c.phone);
                  setCustomerField(null);
                }}
              />
            ) : null}
          </View>

          {error ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}
          {firstTransferError && cart.lines.length > 0 ? (
            <View style={styles.errorBox} testID="pos-collection-error">
              <Text style={styles.errorText}>{firstTransferError}</Text>
            </View>
          ) : null}

          {/* Button takes no testID; the wrapper is the automation handle. */}
          <View testID="pos-record" collapsable={false}>
          <Button
            label={t("app.sales.form.submit")}
            loading={checkout.isPending}
            disabled={!canCheckout}
            onPress={() => {
              mark("pos.checkout-tap");
              void once(() => checkout.mutateAsync());
            }}
          />
          </View>
        </Card>
      ) : null}

      {products.isPending && !products.data ? (
        <SkeletonListRow count={4} avatarSize={44} trailingWidth={48} height={64} />
      ) : null}

      <ScannerSheet
        visible={scannerOpen}
        mode="continuous"
        onClose={() => setScannerOpen(false)}
        onScan={(code) => void resolveCode(code)}
        message={scan?.text ?? null}
        tone={scan?.tone ?? "info"}
        notFound={
          notFoundCode
            ? {
                code: notFoundCode,
                onDismiss: () => setNotFoundCode(null),
                onAdd: () => {
                  const code = notFoundCode;
                  setNotFoundCode(null);
                  setScannerOpen(false);
                  router.push(`/add-product?sku=${encodeURIComponent(code)}&at=${Date.now()}` as never);
                },
              }
            : null
        }
      />
      <CartLineSheet
        line={cart.lines.find((l) => l.productId === editingLineId) ?? null}
        canEditPrice={canEditPrice}
        onClose={() => setEditingLineId(null)}
        onSave={(patch) => editingLineId && cart.setLine(editingLineId, patch)}
      />
      <OrderDiscountSheet
        visible={orderDiscOpen}
        base={totals.afterLines}
        initialType={cart.orderDiscountType}
        initialValue={cart.orderDiscountValue}
        onClose={() => setOrderDiscOpen(false)}
        onApply={(type, value) => cart.setOrderDiscount(type, value)}
      />
    </Screen>
  );
}

/** Local HH:MM of a Date — no Intl on device (see lib/format). */
function localTime(d: Date): string {
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function TotalRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <View style={styles.totalRow}>
      <Text style={[styles.totalLabel, strong && styles.totalStrong]}>{label}</Text>
      <Text numberOfLines={1} style={[styles.totalValue, strong && styles.totalStrong]}>
        {value}
      </Text>
    </View>
  );
}

/**
 * The cart route answers three ways: a machine code (INSUFFICIENT_STOCK), a
 * raw English zod message on 400, or Arabic prose. Only the first is safe to
 * map; the rest fall to a generic line rather than showing an Arabic-speaking
 * shopkeeper "Expected number, received string".
 */
function messageFor(e: unknown): string {
  if (!(e instanceof ApiError)) return t("mobile.pos.saveFailed");
  switch (e.code) {
    case "INSUFFICIENT_STOCK":
      return t("mobile.pos.insufficientStock");
    case "PRODUCT_NOT_FOUND":
      return t("mobile.pos.productGone");
    case "PRODUCT_WRONG_BRANCH":
      return t("mobile.pos.wrongBranch");
    case "CART_EMPTY":
      return t("mobile.pos.cartEmpty");
  }
  switch (e.kind) {
    case "offline":
      return t("mobile.pos.offlineNotSaved");
    case "timeout":
      return t("mobile.pos.timeoutNotSaved");
    case "rateLimited":
      return t("mobile.common.tooManyAttempts");
    case "forbidden":
      return t("mobile.pos.noPermission");
    default:
      return t("mobile.pos.saveFailed");
  }
}

/**
 * Past customers matching what the cashier typed in the name or phone field.
 * Tapping one fills BOTH fields. Rows reuse the product-search result style.
 */
function CustomerSuggestions({
  rows,
  onPick,
}: {
  rows: { phone: string; name: string | null }[];
  onPick: (c: { phone: string; name: string | null }) => void;
}) {
  return (
    <View style={styles.results} testID="pos-customer-suggestions">
      {rows.map((c) => (
        <Pressable
          key={c.phone}
          style={styles.result}
          // Fires before the field's blur hides the list.
          onPressIn={() => onPick(c)}
          accessibilityRole="button"
          accessibilityLabel={`${c.name ?? ""} ${c.phone}`.trim()}
        >
          <View style={styles.resultText}>
            <Text numberOfLines={1} style={styles.resultName}>
              {c.name || c.phone}
            </Text>
            {c.name ? (
              <Text style={[styles.resultStock, { writingDirection: "ltr" }]}>{c.phone}</Text>
            ) : null}
          </View>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  firstProduct: { gap: spacing.md },
  historyRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    minHeight: 56,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  historyRowPressed: { backgroundColor: colors.accentLight },
  historyIcon: {
    width: 36,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
  historyText: { flex: 1, gap: 1 },
  historyTitle: { fontFamily: fonts.semibold, fontSize: 15, color: colors.text, ...RTL_TEXT },
  historyHint: { fontFamily: fonts.regular, fontSize: 12, color: colors.textSecondary, ...RTL_TEXT },
  // fonts.medium matches Field's own label, so the free-standing labels on
  // this card do not read lighter than the ones the inputs draw themselves.
  label: { fontFamily: fonts.medium, fontSize: 14, color: colors.textSecondary, marginBottom: spacing.sm, ...RTL_TEXT },
  recentLabel: { marginTop: spacing.lg },
  muted: { fontFamily: fonts.regular, fontSize: 13, color: colors.textSecondary, marginTop: spacing.sm, ...RTL_TEXT },
  pillRow: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, marginBottom: spacing.sm },
  // Recent-product chips. flexShrink 0 + numberOfLines 1 is the Chip lesson
  // (a shrinking child breaks its text at every space); maxWidth 48% is what
  // keeps this a chip ROW — five 44pt pills with real product names ("Chanel
  // Coco Mademoiselle 50ml") each measured wider than half the card, so Yoga
  // wrapped every one onto its own line and the row read as a vertical list.
  // The cap ellipsises a long name instead; the full name shows in the cart.
  // Same height, corner radius and type size as the payment <Chip>s that share
  // this card, so the two pill rows read as one system; accent tint (not the
  // Chip's bordered outline) keeps "tap to add" distinct from "select one".
  pill: { backgroundColor: colors.accentLight, borderRadius: radius.md, paddingHorizontal: spacing.md, minHeight: MIN_TOUCH, justifyContent: "center", flexShrink: 0, maxWidth: "100%" },
  pillText: { ...RTL_TEXT, fontFamily: fonts.medium, fontSize: 14, color: colors.accent },
  results: { marginTop: spacing.md, gap: spacing.sm },
  result: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.md, minHeight: 56, paddingHorizontal: spacing.lg, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border },
  // Out-of-stock rows are tappable for restockers (routing to /inventory/id),
  // so don't dim the whole row — only the stock caption reads muted below.
  resultOut: { opacity: 1 },
  restockChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: 6,
    borderRadius: radius.full,
    borderWidth: 1,
    borderColor: colors.accent,
    backgroundColor: colors.card,
    flexShrink: 0,
  },
  restockChipText: {
    fontFamily: fonts.semibold,
    fontSize: 12,
    color: colors.accent,
    ...RTL_TEXT,
  },
  resultText: { flexShrink: 1, minWidth: 0 },
  resultName: { fontFamily: fonts.medium, fontSize: 15, color: colors.text, ...RTL_TEXT },
  resultStock: { fontFamily: fonts.regular, fontSize: 12, color: colors.textSecondary, ...RTL_TEXT },
  resultPrice: { ...RTL_TEXT, fontFamily: fonts.bold, fontSize: 15, color: colors.text, fontVariant: ["tabular-nums"], flexShrink: 0 },
  cartList: { gap: spacing.sm },
  cartRow: { gap: spacing.xs, paddingVertical: spacing.sm, borderBottomWidth: 1, borderBottomColor: colors.border },
  cartHead: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
  cartControls: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.sm },
  cartText: { flex: 1, minWidth: 0 },
  // Negative end margin pulls the 44pt hit box out so the 18pt glyph's outer
  // edge lands on the edge the line total and totals column share (Field.tsx
  // does the same for its eye slot).
  trashBtn: { width: MIN_TOUCH, height: MIN_TOUCH, alignItems: "center", justifyContent: "center", marginTop: -spacing.sm, marginEnd: -((MIN_TOUCH - TRASH_ICON) / 2) },
  cartName: { fontFamily: fonts.medium, fontSize: 14, color: colors.text, ...RTL_TEXT },
  unitBtn: { flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start", marginTop: 2 },
  unitBtnText: { fontFamily: fonts.medium, fontSize: 12, color: colors.accent, textDecorationLine: "underline", fontVariant: ["tabular-nums"] },
  unitStrike: { fontFamily: fonts.regular, fontSize: 12, color: colors.textSecondary, textDecorationLine: "line-through" },
  lineTotalCol: { alignItems: "flex-end", gap: 2 },
  discBadge: { fontFamily: fonts.medium, fontSize: 11, color: colors.successStrong, backgroundColor: colors.successLight, borderRadius: radius.md, paddingHorizontal: 6, paddingVertical: 1, overflow: "hidden" },
  orderDiscBtn: { marginTop: spacing.md },
  cartUnit: { fontFamily: fonts.regular, fontSize: 12, color: colors.textSecondary, ...RTL_TEXT },
  qty: { flexDirection: "row", alignItems: "center", gap: 4 },
  qtyBtn: { width: MIN_TOUCH, height: MIN_TOUCH, borderRadius: radius.md, borderWidth: 1, borderColor: colors.accent, alignItems: "center", justifyContent: "center" },
  qtyBtnDisabled: { opacity: 0.35 },
  qtyValue: { minWidth: 28, textAlign: "center", fontFamily: fonts.bold, fontSize: 15, color: colors.text, fontVariant: ["tabular-nums"] },
  // End-aligned (textAlign "right" = END under the Fabric swap) so a column of
  // line totals rags against the same edge whatever their digit count.
  cartTotal: { fontFamily: fonts.bold, fontSize: 15, color: colors.text, fontVariant: ["tabular-nums"], flexShrink: 0, textAlign: "right" },
  totals: { marginTop: spacing.lg, marginBottom: spacing.lg, gap: 6 },
  totalRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: spacing.md },
  totalLabel: { ...RTL_TEXT, fontFamily: fonts.regular, fontSize: 14, color: colors.textSecondary },
  totalValue: { ...RTL_TEXT, fontFamily: fonts.medium, fontSize: 14, color: colors.text, fontVariant: ["tabular-nums"] },
  totalStrong: { ...RTL_TEXT, fontFamily: fonts.bold, fontSize: 18, color: colors.text },
  customer: { gap: spacing.md, marginTop: spacing.sm, marginBottom: spacing.lg },
  errorBox: { backgroundColor: colors.dangerLight, borderRadius: radius.md, padding: spacing.md, marginBottom: spacing.md },
  scanStrip: { marginTop: spacing.sm, minHeight: 44, justifyContent: "center", borderRadius: radius.md, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, backgroundColor: colors.neutralTint },
  scanStripSuccess: { backgroundColor: colors.successLight },
  scanStripError: { backgroundColor: colors.dangerLight },
  // Centred on purpose (no RTL_TEXT): the feedback strip is a banner, not a
  // start-aligned label — and RTL_TEXT after textAlign would win and pin it left.
  scanStripText: { fontFamily: fonts.medium, fontSize: 14, color: colors.neutralText, textAlign: "center" },
  scanStripTextSuccess: { color: colors.successStrong },
  scanStripTextError: { color: colors.danger },
  errorText: { fontFamily: fonts.medium, fontSize: 14, color: colors.danger, textAlign: "center" },
  successHead: { flexDirection: "row", alignItems: "center", gap: spacing.sm, marginBottom: 4 },
  successTitle: { fontFamily: fonts.bold, fontSize: 18, color: colors.successStrong, ...RTL_TEXT },
  successTitlePending: { color: colors.warningStrong },
  successTitleFailed: { color: colors.danger },
  successTitleRemoved: { color: colors.textSecondary },
  successInvoice: { fontFamily: fonts.regular, fontSize: 13, color: colors.textSecondary, ...RTL_TEXT },
  successMeta: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.sm, flexWrap: "wrap", marginBottom: spacing.md },
  successHint: { fontFamily: fonts.regular, fontSize: 13, color: colors.textSecondary, marginTop: -spacing.xs, ...RTL_TEXT },
  successHintDanger: { color: colors.danger },
  collectionResult: { gap: spacing.xs, marginTop: spacing.xs, marginBottom: spacing.sm, alignItems: "flex-start" },
  collectionHint: { marginTop: 0 },
  receipt: { gap: 6, marginBottom: spacing.lg, paddingTop: spacing.md, borderTopWidth: 1, borderTopColor: colors.border },
  receiptRow: { flexDirection: "row", justifyContent: "space-between", gap: spacing.md },
  receiptName: { flexShrink: 1, fontFamily: fonts.regular, fontSize: 14, color: colors.text, ...RTL_TEXT },
  receiptAmt: { ...RTL_TEXT, fontFamily: fonts.medium, fontSize: 14, color: colors.text, fontVariant: ["tabular-nums"] },
  receiptTotal: { marginTop: 4, paddingTop: spacing.sm, borderTopWidth: 1, borderTopColor: colors.border },
  receiptTotalLabel: { ...RTL_TEXT, fontFamily: fonts.bold, fontSize: 16, color: colors.text },
  receiptTotalAmt: { ...RTL_TEXT, fontFamily: fonts.bold, fontSize: 18, color: colors.text, fontVariant: ["tabular-nums"] },
});
