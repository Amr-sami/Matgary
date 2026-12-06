"use client";

import { useState, useEffect, useMemo, useRef } from "react";
import { useSession } from "next-auth/react";
import { can } from "@/lib/permissions";
import { useSearchParams } from "next/navigation";
import { ProductSearchSelect } from "./ProductSearchSelect";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { useBranches } from "@/hooks/useBranches";
import { recordCartSaleOfflineAware } from "@/lib/offline/recordCartSale";
import {
  calcLineDiscount,
  clampLoyaltyRedemption,
  computeCartTotals,
} from "@/lib/sales/cart-math";
import { useCart } from "@/hooks/useCart";
import { useOrderAdjustments } from "@/hooks/useOrderAdjustments";
import { useCustomerPayment } from "@/hooks/useCustomerPayment";
import { useProducts } from "@/hooks/useProducts";
import { useCategories } from "@/hooks/useCategories";
import { usePosCatalog } from "@/hooks/usePosCatalog";
import { OfflineCatalogPanel } from "./OfflineCatalogPanel";
import { useCustomersData } from "@/hooks/useCustomersData";
import { useShopSettings } from "@/hooks/useShopSettings";
import { buildWhatsAppLink, substitute } from "@/lib/settings";
import { sendViaGreenApi, sendViaWhatsAppCloud } from "@/lib/whatsapp";
import type { Product, DiscountType, PaymentMethod } from "@/lib/types";
import { Printer, Percent, DollarSign, Calendar, Plus, Trash2, ShoppingCart } from "@/lib/icons";
import { CustomerAutocomplete, type CustomerSuggestion } from "./CustomerAutocomplete";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { formatCurrency } from "@/lib/i18n/format";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listRecentlySoldProductIds } from "@/lib/api/sales";
import { invalidateAfterDecision, useCollectionsAccess } from "@/hooks/useCollections";
import { useCollectionAccounts } from "@/hooks/useCollectionAccounts";
import { TransferPanel } from "@/components/collections/TransferPanel";
import { CollectionPill } from "@/components/collections/CollectionPill";
import {
  accountsForMethod,
  collectionOptionsFromDraft,
  isDigital,
  methodsFor,
  validateTransfer,
} from "@/components/collections/rules";
import { receiptPaymentInfo, type ReceiptPayment } from "@/lib/receipt-strings";
import { NumberInput } from "@/components/ui/NumberInput";
import { numberFieldValue, parseNumberField } from "@/lib/forms/number-field";
import { validationText, type ValidationDict } from "@/lib/forms/messages";
import { ApiError, apiFieldErrors } from "@/lib/forms/api-error";
import { localToday } from "@/lib/forms/dates";
import { useSubmitLock } from "@/lib/forms/submit-lock";
import { useNumericDraft } from "./useNumericDraft";
import {
  SALE_LIMITS,
  applyCreditSpec,
  customDateIssue,
  customerPhoneIssue,
  discountIssue,
  discountSpec,
  paidNowSpec,
  priceIssue,
  priceSpec,
  qtyIssue,
  qtySpec,
  redeemPointsSpec,
  saleFieldForPath,
  textMaxIssue,
  type Issue,
} from "./sale-form-validation";

export interface ReceiptSaleData {
  saleId?: string;
  productName: string;
  brand?: string;
  quantity: number;
  pricePerUnit: number;
  subtotal: number;
  discountType?: DiscountType;
  discountValue?: number;
  discountAmount: number;
  totalPrice: number;
  saleDate: Date;
  /** Doc 15 spec 12 §4.3 / 13 §4.15: the method row (instapay / wallet /
   *  card) with the receiving account's mask — never a confirmation status.
   *  Reprints from the sales list carry the method only. */
  payment?: ReceiptPayment;
}

export interface ReceiptInvoiceData {
  invoiceId?: string;
  saleDate: Date;
  lines: {
    productName: string;
    brand?: string;
    quantity: number;
    pricePerUnit: number;
    subtotal: number;
    lineDiscountAmount: number;
  }[];
  cartSubtotal: number;
  orderDiscountAmount: number;
  totalPrice: number;
  /** Partial payment snapshot: amount the customer handed over at the
   *  counter. The receipt surfaces "PAID / ON ACCOUNT" lines when this is
   *  set and less than `totalPrice`. Undefined ⇒ fully paid (no extra
   *  lines printed). */
  amountPaid?: number;
  note?: string;
  /** Loyalty redemption + earn snapshot at the moment of sale. Rendered on
   *  the receipt only when the branch's `receiptShowLoyalty` is on AND at
   *  least one of these values is non-zero. */
  loyaltyPointsRedeemed?: number;
  loyaltyCreditApplied?: number;
  loyaltyPointsEarned?: number;
  loyaltyPointsBalance?: number;
  loyaltyCreditBalance?: number;
  /** Doc 15 spec 12 §4.3 / 13 §4.15: method + receiving-account masks
   *  (13's `receiptPaymentInfo`); spec 13's renderers print it. */
  payment?: ReceiptPayment;
}

interface CartLineState {
  product: Product;
  quantity: number;
  pricePerUnit: number;
  lineDiscountType: DiscountType;
  lineDiscountValue: number;
}

interface SaleFormProps {
  onSuccess: () => void;
  onPrintLastSale?: (data: ReceiptSaleData) => void;
  onPrintLastInvoice?: (data: ReceiptInvoiceData) => void;
  preselectedProduct?: Product | null;
}

export function SaleForm({
  onSuccess,
  onPrintLastSale: _onPrintLastSale,
  onPrintLastInvoice,
  preselectedProduct,
}: SaleFormProps) {
  const dict = useDictionary();
  const locale = useLocale();
  const t = dict.app.sales.form;
  const fmt = (n: number) => formatCurrency(n, locale);
  const fallbackName = t.customer.fallbackName;
  // Recent products: product ids by latest sale (audit 2026-12, A-4) instead
  // of scanning the whole 60-day sales list for them.
  const { data: recentIds = EMPTY_IDS } = useQuery({
    queryKey: ["sales", "recent-products", 100],
    queryFn: () => listRecentlySoldProductIds(100),
    staleTime: 30_000,
  });
  const { suggestions: pastCustomers } = useCustomersData();
  const { products, dataUpdatedAt: productsUpdatedAt } = useProducts();
  const { data: categories, loading: categoriesLoading } = useCategories();
  const { settings } = useShopSettings();
  const searchParams = useSearchParams();
  // Multi-store + offline POS: every sale carries the tenant + branch ids
  // so the outbox row can replay against the correct store even if the
  // cashier later switches branches mid-shift.
  const { data: session } = useSession();
  const tenantId = session?.user?.tenantId ?? null;
  const { current: activeBranch, confirmed: branchConfirmed } = useBranches();
  const branchId = activeBranch?.id ?? null;
  const userId = session?.user?.id ?? null;
  // SEC-06: the server refuses a non-list price, a date older than 72 h and
  // an oversell unless the user holds the owner-granted permission; the
  // form only stops offering what would be refused.
  const principal = session?.user
    ? { role: session.user.role ?? null, permissions: session.user.permissions ?? [] }
    : null;
  const canOverridePrice = can(principal, "override_price");
  const canBackdate = can(principal, "backdate_sales");
  // Earliest pickable day without backdate_sales: two days back at 12:00 is
  // always inside the server's 72 h window.
  const [twoDaysAgoStr] = useState(() => {
    const d = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  });
  const minCustomDate = canBackdate ? undefined : twoDaysAgoStr;

  // Offline reload (audit 2026-12, final phase — A-5). The live session's
  // identity decides whose snapshot may ever be shown on this browser; a
  // different user or tenant signing in purges everyone else's snapshots.
  // Only a branch the server confirmed for this session (not the cached
  // seed, which may belong to the previous account on this browser).
  const liveIdentity = useMemo(
    () => (userId && tenantId && branchId && branchConfirmed ? { userId, tenantId, branchId } : null),
    [userId, tenantId, branchId, branchConfirmed],
  );
  useEffect(() => {
    if (!liveIdentity) return;
    void import("@/lib/offline/snapshot").then((m) => m.rememberOfflineIdentity(liveIdentity));
  }, [liveIdentity]);
  const catalog = usePosCatalog(liveIdentity);

  // Keep the offline snapshot warm: while online, write the product list
  // this page already loaded (useProducts) to IndexedDB, at most every
  // 5 minutes. Audit 2026-12 follow-up: this used to re-download the same
  // catalogue from /api/pos/bootstrap (2.4 MB for a 10k-product store) on
  // every page open and every 5 minutes; buildPosSnapshot is the exact
  // mapping that route uses, so the stored snapshot is unchanged. Skipped
  // while offline so local decrements (decrementSnapshotStock) survive,
  // exactly like the old fetch, which could not run offline either.
  const branchName = activeBranch?.name ?? "";
  const snapshotInput = useRef({ products, categories, productsUpdatedAt, branchName });
  useEffect(() => {
    snapshotInput.current = { products, categories, productsUpdatedAt, branchName };
  }, [products, categories, productsUpdatedAt, branchName]);
  const snapshotReady = productsUpdatedAt > 0 && !categoriesLoading;
  useEffect(() => {
    if (!tenantId || !branchId || !userId || !branchConfirmed || !snapshotReady) return;
    let cancelled = false;
    const write = async () => {
      if (cancelled) return;
      if (typeof navigator !== "undefined" && !navigator.onLine) return;
      const cur = snapshotInput.current;
      if (cur.productsUpdatedAt === 0) return;
      try {
        const [{ writeSnapshot }, { buildPosSnapshot }] = await Promise.all([
          import("@/lib/offline/snapshot"),
          import("@/lib/offline/snapshot-shape"),
        ]);
        await writeSnapshot(
          tenantId,
          branchId,
          buildPosSnapshot({
            branch: { id: branchId, name: cur.branchName },
            fetchedAt: cur.productsUpdatedAt,
            products: cur.products,
            categories: cur.categories,
          }),
          cur.productsUpdatedAt,
          userId,
        );
      } catch {
        // Best-effort: a failed write just leaves the previous snapshot
        // in place, which is exactly what we want.
      }
    };
    void write();
    const timer = setInterval(write, 5 * 60 * 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [tenantId, branchId, userId, branchConfirmed, snapshotReady]);

  // Cart + line builder state. Extracted to hooks/useCart so the cart
  // logic is independently testable and the SaleForm orchestrator can
  // shed responsibility. The hook returns the full surface so existing
  // call sites work unchanged.
  const cartHook = useCart({ products, preselectedProduct });
  const {
    selectedProduct,
    setSelectedProduct,
    quantity,
    setQuantity,
    pricePerUnit,
    setPricePerUnit,
    lineDiscountType,
    setLineDiscountType,
    lineDiscountValue,
    setLineDiscountValue,
    cart,
    setCart,
    remainingStockForCurrent,
    canAddCurrentLine,
    handleAddToCart,
    handleScanProduct,
    handleRemoveLine,
    buildPreviewLines,
  } = cartHook;

  // Order-level fields (note, order discount, optional custom date).
  const {
    note,
    setNote,
    orderDiscountType,
    setOrderDiscountType,
    orderDiscountValue,
    setOrderDiscountValue,
    useCustomDate,
    setUseCustomDate,
    customDate,
    setCustomDate,
    todayStr,
  } = useOrderAdjustments();

  // Customer + payment + loyalty (incl. debounced wallet fetch).
  const {
    customerName,
    setCustomerName,
    customerPhone,
    setCustomerPhone,
    paymentMethod,
    setPaymentMethod,
    amountPaidNowInput,
    setAmountPaidNowInput,
    walletPoints,
    walletCredit,
    redeemPointsInput,
    setRedeemPointsInput,
    applyCreditInput,
    setApplyCreditInput,
    transfer,
    setTransfer,
    resetPayment,
  } = useCustomerPayment({ loyaltyEnabled: !!settings.loyaltyEnabled });

  const { pending: loading, run: runSubmit } = useSubmitLock();
  /** Server field errors (VALIDATION_ERROR fields[]) keyed by POS field. */
  const [serverFields, setServerFields] = useState<Record<string, string>>({});
  /** Inline errors show after a submit attempt even for untouched fields. */
  const [submitTried, setSubmitTried] = useState(false);

  // Digital collections (doc 15 spec 12 §4.3). With the feature off (or an
  // unknown / old server) the grid is exactly today's four chips.
  const queryClient = useQueryClient();
  // The offline outbox is drained (and its queue shown) by OfflineQueue,
  // which AppShell renders on every page (SEC-07). A drain sends only the
  // rows of the identity the server reports for this browser's session.
  const collections = useCollectionsAccess();
  const collectionsOn = collections.features.collections;
  const {
    accounts: collectionAccounts,
    branchId: accountsBranchId,
    state: accountsState,
  } = useCollectionAccounts({ enabled: collectionsOn });
  const digitalSelected = collectionsOn && isDigital(paymentMethod);
  const listedAccounts = digitalSelected
    ? accountsForMethod(collectionAccounts, paymentMethod, accountsBranchId ?? branchId)
    : [];
  /** The result line under the submit button: "awaiting confirmation". */
  const [lastCollectionStatus, setLastCollectionStatus] = useState<"pending" | null>(null);
  // The feature flipped off while `wallet` was picked → back to cash.
  useEffect(() => {
    if (!collectionsOn && paymentMethod === "wallet") setPaymentMethod("cash");
  }, [collectionsOn, paymentMethod, setPaymentMethod]);
  // Cleared as soon as the next sale starts (a line lands in the cart);
  // adjusted during render, React's "reset state on prop change" pattern.
  const [prevCartLength, setPrevCartLength] = useState(cart.length);
  if (cart.length !== prevCartLength) {
    setPrevCartLength(cart.length);
    if (cart.length > 0 && lastCollectionStatus) setLastCollectionStatus(null);
  }

  // Last invoice for receipt
  const [lastInvoice, setLastInvoice] = useState<ReceiptInvoiceData | null>(null);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA");
      if (e.key === "/" && !isTyping) {
        e.preventDefault();
        document.getElementById("sale-product-search")?.focus();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);

  // Past customers (phone-keyed) for autocomplete — built on the server by
  // buildCustomerSuggestions, the exact code that used to run here over every
  // customer-bearing sales line (audit 2026-12 follow-up).

  const handleCustomerPick = (entry: CustomerSuggestion) => {
    if (entry.name) setCustomerName(entry.name);
    if (entry.phone) setCustomerPhone(entry.phone);
  };

  const recentProducts = (() => {
    const seen = new Set<string>();
    const out: Product[] = [];
    for (const productId of recentIds) {
      if (out.length >= 5) break;
      if (seen.has(productId)) continue;
      seen.add(productId);
      const p = products.find((x) => x.id === productId);
      if (p && p.quantity > 0) out.push(p);
    }
    return out;
  })();

  // Include the in-progress line (selected product + qty/price) in the
  // live preview so users see totals before clicking "Add to cart".
  const previewLines = buildPreviewLines();

  // Cart + order-discount math (pure helper — see lib/sales/cart-math.ts)
  const cartTotals = computeCartTotals(previewLines, {
    type: orderDiscountType,
    value: orderDiscountValue,
  });
  const cartSubtotalGross = cartTotals.subtotalGross;
  const cartLineDiscountTotal = cartTotals.lineDiscountTotal;
  const cartAfterLines = cartTotals.afterLines;
  const orderDiscountAmount = cartTotals.orderDiscount;
  const cartAfterOrderDiscount = cartTotals.afterOrderDiscount;

  // Loyalty redemption preview — live-recompute as cashier types, cap +
  // trim to mirror server-side rules (preserve credit, cut points first).
  // The cashier sees the EXACT final number before submitting.
  const loyaltyClamp = clampLoyaltyRedemption({
    // Shared parser (Arabic digits, decimal comma) so the preview matches
    // what is sent; an invalid entry previews as 0 and blocks the sale.
    requestedRedeemPoints: numberFieldValue(redeemPointsInput, { kind: "integer", optional: true }) ?? 0,
    requestedApplyCredit: numberFieldValue(applyCreditInput, { kind: "money", optional: true }) ?? 0,
    walletPoints,
    walletCredit,
    egpPerPoint: settings.loyaltyEgpPerPoint || 0,
    cartAfterOrderDiscount,
  });
  const loyaltyDiscountAmount = loyaltyClamp.loyaltyDiscount;
  const loyaltyPointsAppliedDisplay = loyaltyClamp.pointsApplied;
  const loyaltyCreditAppliedDisplay = loyaltyClamp.creditApplied;

  const cartTotal = Math.max(0, cartAfterOrderDiscount - loyaltyDiscountAmount);

  const transferCheck = validateTransfer({
    method: digitalSelected ? paymentMethod : "cash",
    draft: transfer,
    total: cartTotal,
    listed: listedAccounts,
    accountsKnown: accountsState !== "unknown",
    // 08 §4.4: default true when the branch setting is unknown.
    requireAccount: collections.config?.requireAccount ?? true,
  });

  // ---- Input validation (strings → shared parser; nothing coerced) ------
  const vText = (i: Issue) => (i ? validationText(i, dict as unknown as ValidationDict, locale) : undefined);
  const qtyDraft = useNumericDraft(quantity, setQuantity, qtySpec);
  const priceDraft = useNumericDraft(pricePerUnit, setPricePerUnit, priceSpec);
  const lineDiscSpec = discountSpec(lineDiscountType, quantity * pricePerUnit);
  const lineDiscDraft = useNumericDraft(lineDiscountValue, setLineDiscountValue, lineDiscSpec);
  const orderDiscSpec = discountSpec(orderDiscountType, cartAfterLines);
  const orderDiscDraft = useNumericDraft(orderDiscountValue, setOrderDiscountValue, orderDiscSpec);
  const qtyErr = vText(qtyIssue(qtyDraft.raw));
  const priceErr = vText(priceIssue(priceDraft.raw));
  const lineDiscErr = vText(discountIssue(lineDiscDraft.raw, lineDiscountType, quantity * pricePerUnit));
  const lineDraftInvalid = !!selectedProduct && !!(qtyErr || priceErr || lineDiscErr);
  const orderDiscErr = vText(discountIssue(orderDiscDraft.raw, orderDiscountType, cartAfterLines));
  const loyaltyVisible = !!settings.loyaltyEnabled && !!customerPhone.trim() && (walletPoints > 0 || walletCredit > 0);
  const redeemErr = loyaltyVisible
    ? vText(issueFor(redeemPointsInput, redeemPointsSpec(walletPoints)))
    : undefined;
  const creditErr = loyaltyVisible
    ? vText(issueFor(applyCreditInput, applyCreditSpec(walletCredit)))
    : undefined;
  const paidNowErr =
    paymentMethod === "deferred" ? vText(issueFor(amountPaidNowInput, paidNowSpec(cartTotal))) : undefined;
  const phoneIssue = customerPhoneIssue(customerPhone);
  const phoneErr = phoneIssue
    ? phoneIssue.code === "INVALID_PHONE"
      ? t.errors.invalidCustomerPhone
      : vText(phoneIssue)
    : undefined;
  const nameErr = vText(textMaxIssue(customerName, SALE_LIMITS.customerNameMax));
  const noteErr = vText(textMaxIssue(note, SALE_LIMITS.noteMax));
  const dateIssue = useCustomDate ? customDateIssue(customDate, todayStr, minCustomDate) : null;
  const dateErr =
    dateIssue === "INVALID_DATE"
      ? t.errors.invalidDate
      : dateIssue === "FUTURE_DATE"
        ? t.errors.futureDate
        : dateIssue === "TOO_EARLY"
          ? t.errors.backdateForbidden
          : undefined;
  const formInvalid =
    lineDraftInvalid ||
    !!(orderDiscErr || redeemErr || creditErr || paidNowErr || phoneErr || nameErr || noteErr || dateErr);
  /** Server field error (if any) for a field, else the local one. */
  const fieldErr = (key: string, local: string | undefined) =>
    local ?? serverFields[key];
  const showErr = (key: string, local: string | undefined) =>
    submitTried ? fieldErr(key, local) : serverFields[key];

  const handleSubmit = () => runSubmit(submitSale);

  const submitSale = async () => {
    setSubmitTried(true);
    setServerFields({});
    if (formInvalid) return;
    // Auto-add the current in-progress line to the cart if any
    let lines: CartLineState[] = cart;
    if (selectedProduct && quantity >= 1 && pricePerUnit >= 1 && canAddCurrentLine) {
      lines = [
        ...cart,
        {
          product: selectedProduct,
          quantity,
          pricePerUnit,
          lineDiscountType,
          lineDiscountValue,
        },
      ];
    }
    if (lines.length === 0) return;

    let saleDate: Date = new Date();
    if (useCustomDate && customDate) {
      // Validated above (real day, ≤ local today); the wire format is
      // unchanged: local noon (undefined rule 18).
      const parsed = new Date(`${customDate}T12:00:00`);
      const nowMs = Date.now();
      // Today's date means "now": noon later today would be a future sale
      // date, which the server refuses.
      saleDate = parsed.getTime() > nowMs ? new Date(nowMs) : parsed;
    }

    if (!tenantId || !branchId || !userId) {
      alert(t.errors.sessionMissing);
      return;
    }

    try {
      const result = await recordCartSaleOfflineAware(
        {
          tenantId,
          branchId,
          userId,
          // An admin acting as the owner is a different session from the
          // owner's own: rows it queues never replay under the owner (SEC-07).
          actor: session?.impersonation?.sessionId ? `imp:${session.impersonation.sessionId}` : "self",
        },
        lines.map((l) => ({
          productId: l.product.id,
          quantity: l.quantity,
          pricePerUnit: l.pricePerUnit,
          lineDiscountType: l.lineDiscountValue > 0 ? l.lineDiscountType : undefined,
          lineDiscountValue: l.lineDiscountValue > 0 ? l.lineDiscountValue : undefined,
        })),
        {
          note: note || undefined,
          orderDiscountType: orderDiscountValue > 0 ? orderDiscountType : undefined,
          orderDiscountValue: orderDiscountValue > 0 ? orderDiscountValue : undefined,
          customDate: useCustomDate ? saleDate : undefined,
          customerName: customerName.trim() || undefined,
          customerPhone: customerPhone.trim() || undefined,
          paymentMethod,
          // Digital collections: account / payer hints / split parts. The
          // same object feeds the live POST and the outbox (one key).
          ...collectionOptionsFromDraft(paymentMethod, transfer, collectionsOn),
          // Loyalty redemption — server validates against current wallet
          // and refuses if balance is short or programme is disabled.
          // Validated above: whole points ≤ wallet, credit ≤ 2 dp ≤ wallet.
          // Same parse as the preview (clampLoyaltyRedemption above).
          redeemPoints: numberFieldValue(redeemPointsInput, { kind: "integer", optional: true }) ?? 0,
          applyCreditEgp: numberFieldValue(applyCreditInput, { kind: "money", optional: true }) ?? 0,
          // Partial payment on آجل: how much the customer handed over now.
          // Server clamps to [0, finalTotal]. Sending 0 (the default) keeps
          // the simple "full receipt on account" flow working as before.
          amountPaidNow:
            paymentMethod === "deferred"
              ? (numberFieldValue(amountPaidNowInput, paidNowSpec(cartTotal)) ?? 0)
              : undefined,
        }
      );

      const linesGross = lines.reduce(
        (s, l) => s + l.quantity * l.pricePerUnit,
        0
      );
      const lineDiscTotal = lines.reduce(
        (s, l) =>
          s +
          calcLineDiscount(
            l.quantity,
            l.pricePerUnit,
            l.lineDiscountType,
            l.lineDiscountValue
          ),
        0
      );
      const after = linesGross - lineDiscTotal;
      const orderDisc =
        orderDiscountValue > 0 && after > 0
          ? Math.min(
              orderDiscountType === "percentage"
                ? Math.round((after * orderDiscountValue) / 100)
                : orderDiscountValue,
              after
            )
          : 0;
      const total = after - orderDisc;

      // Loyalty snapshot for the printed receipt — mirror the same cap-and-trim
      // logic the server applied so what we print matches what was committed.
      // pointsEarned uses the FINAL paid amount (after redemption), matching
      // recordCartSale's earnPoints call.
      const earnRate = settings.loyaltyEnabled
        ? settings.loyaltyPointsPerEgp || 0
        : 0;
      const paidTotal = Math.max(0, total - loyaltyDiscountAmount);
      const pointsEarned =
        settings.loyaltyEnabled && earnRate > 0
          ? Math.floor(paidTotal * earnRate)
          : 0;
      const finalPoints = Math.max(
        0,
        walletPoints - loyaltyPointsAppliedDisplay + pointsEarned,
      );
      const finalCredit = Math.max(0, walletCredit - loyaltyCreditAppliedDisplay);

      const invoiceForReceipt: ReceiptInvoiceData = {
        invoiceId: result.invoiceId,
        saleDate,
        lines: lines.map((l) => ({
          productName: l.product.name,
          brand: l.product.brand,
          quantity: l.quantity,
          pricePerUnit: l.pricePerUnit,
          subtotal: l.quantity * l.pricePerUnit,
          lineDiscountAmount: calcLineDiscount(
            l.quantity,
            l.pricePerUnit,
            l.lineDiscountType,
            l.lineDiscountValue
          ),
        })),
        cartSubtotal: linesGross,
        orderDiscountAmount: orderDisc,
        // The actual paid amount — receipt's TOTAL line should match what
        // the customer handed over, post-loyalty. Pre-loyalty subtotal
        // still appears above as SUBTOTAL so the math reads correctly.
        totalPrice: paidTotal,
        // Partial-payment IOU lines on the receipt. We pass undefined on
        // non-deferred sales (or fully-paid deferred ones) so the receipt
        // stays clean. The clamp matches the server's invariant.
        amountPaid:
          paymentMethod === "deferred"
            ? Math.max(
                0,
                Math.min(numberFieldValue(amountPaidNowInput, paidNowSpec(Infinity)) ?? 0, paidTotal),
              )
            : undefined,
        note: note || undefined,
        loyaltyPointsRedeemed: loyaltyPointsAppliedDisplay || undefined,
        loyaltyCreditApplied: loyaltyCreditAppliedDisplay || undefined,
        loyaltyPointsEarned: pointsEarned || undefined,
        loyaltyPointsBalance: customerPhone.trim() ? finalPoints : undefined,
        loyaltyCreditBalance: customerPhone.trim() ? finalCredit : undefined,
        // The receiving account(s) of a digital sale, as masks.
        payment: receiptPaymentInfo(
          paymentMethod,
          digitalSelected
            ? (transfer.parts.length > 0 ? transfer.parts.map((p) => p.accountId) : [transfer.accountId])
                .map((id) => collectionAccounts.find((a) => a.id === id))
                .filter((a): a is (typeof collectionAccounts)[number] => !!a)
            : [],
        ),
      };
      setLastInvoice(invoiceForReceipt);

      // After-sale WhatsApp delivery.
      // Rule: when any auto-send provider is enabled (Cloud API or Green API),
      // NEVER open a wa.me tab — those toggles are hard kill-switches. wa.me
      // only fires when both providers are off AND autoOpenWhatsApp is on.
      // When both providers are configured, Cloud API wins (it's the official
      // channel and doesn't risk number bans).
      const trimmedPhone = customerPhone.trim();
      if (trimmedPhone && result.saleIds.length > 0) {
        const message = substitute(settings.messageTemplate, {
          customerName: customerName.trim() || fallbackName,
          customerPhone: trimmedPhone,
          invoiceId: result.invoiceId,
          invoiceCode: result.invoiceId.slice(-8).toUpperCase(),
          totalPrice: fmt(total),
          productNames: lines.map((l) => l.product.name).join("، "),
          date: saleDate.toLocaleDateString(
            locale === "en" ? "en-EG" : "ar-EG",
            { numberingSystem: "latn" } as Intl.DateTimeFormatOptions,
          ),
          shopName: settings.shopName,
          shopPhone: settings.shopPhone,
        });

        // Cloud API takes priority over Green API.
        const useCloud =
          settings.whatsappCloudEnabled &&
          !!settings.whatsappCloudPhoneId &&
          !!settings.whatsappCloudToken;
        const useGreen =
          !useCloud &&
          settings.greenApiEnabled &&
          !!settings.greenApiInstanceId &&
          !!settings.greenApiToken;

        // Phase 6: receipt-template path takes priority over PDF when
        // configured. Bypasses Meta's 24-hour window and renders
        // natively in WhatsApp instead of as an attachment.
        const useReceiptTemplate =
          useCloud &&
          !!settings.receiptTemplateName &&
          !!settings.receiptTemplateLanguage;

        if (useReceiptTemplate) {
          const productNames = lines
            .map((l) => l.product.name)
            .join("، ")
            .slice(0, 1024);
          fetch("/api/whatsapp/cloud/send-template", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              phone: trimmedPhone,
              templateName: settings.receiptTemplateName,
              language: settings.receiptTemplateLanguage,
              components: [
                {
                  type: "body",
                  parameters: [
                    {
                      type: "text",
                      text: customerName.trim() || fallbackName,
                    },
                    {
                      type: "text",
                      text: result.invoiceId.slice(-8).toUpperCase(),
                    },
                    { type: "text", text: fmt(total) },
                    { type: "text", text: productNames },
                  ],
                },
              ],
            }),
          })
            .then((r) => r.json())
            .then((res) => {
              if (res?.ok) {
                console.log(
                  "[whatsapp] receipt template sent",
                  res.clientMessageId,
                );
              } else {
                console.warn("[whatsapp] receipt template failed", res);
              }
            })
            .catch((e) =>
              console.warn("[whatsapp] receipt template network error", e),
            );
        } else if (useCloud) {
          // PDF caption builder — same logic as the Green API branch.
          const buildCaption = () =>
            substitute(settings.messageTemplate, {
              customerName: customerName.trim() || fallbackName,
              customerPhone: trimmedPhone,
              invoiceId: result.invoiceId,
              invoiceCode: result.invoiceId.slice(-8).toUpperCase(),
              totalPrice: fmt(total),
              productNames: lines.map((l) => l.product.name).join("، "),
              date: saleDate.toLocaleDateString(
                locale === "en" ? "en-EG" : "ar-EG",
                { numberingSystem: "latn" } as Intl.DateTimeFormatOptions,
              ),
              shopName: settings.shopName,
              shopPhone: settings.shopPhone,
            })
              .replace(/\n{3,}/g, "\n\n")
              .trim();

          if (settings.sendAsPdf) {
            const invoicePayload = {
              invoiceId: result.invoiceId,
              saleDate: saleDate.toISOString(),
              customerName: customerName.trim() || undefined,
              customerPhone: trimmedPhone,
              lines: lines.map((l) => ({
                productName: l.product.name,
                brand: l.product.brand,
                quantity: l.quantity,
                pricePerUnit: l.pricePerUnit,
                subtotal: l.quantity * l.pricePerUnit,
                lineDiscountAmount: calcLineDiscount(
                  l.quantity,
                  l.pricePerUnit,
                  l.lineDiscountType,
                  l.lineDiscountValue
                ),
              })),
              cartSubtotal: cartSubtotalGross,
              orderDiscountAmount,
              totalPrice: total,
              // آجل partial payment → PDF prints PAID + ON ACCOUNT.
              ...(paymentMethod === "deferred"
                ? { amountPaid: Math.max(0, Math.min(numberFieldValue(amountPaidNowInput, paidNowSpec(Infinity)) ?? 0, total)) }
                : {}),
              note: note || undefined,
              shopName: settings.shopName,
              shopPhone: settings.shopPhone,
              // Receipt identity + per-row visibility toggles — sent as-is;
              // the PDF renderer applies the toggles so a hidden row is
              // omitted from the attachment the customer receives.
              shopAddress: settings.receiptAddress,
              slogan: settings.receiptSlogan,
              taxRegistration: settings.receiptTaxRegistration,
              taxCardNumber: settings.receiptTaxCardNumber,
              returnPolicy: settings.receiptReturnPolicy,
              referencePrefix: settings.receiptReferencePrefix,
              showAddress: settings.receiptShowAddress,
              showSlogan: settings.receiptShowSlogan,
              showTaxInfo: settings.receiptShowTaxInfo,
              showReturnPolicy: settings.receiptShowReturnPolicy,
              blockAlignments: settings.receiptBlockAlignments,
            };
            fetch("/api/whatsapp/cloud/send-pdf", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                phone: trimmedPhone,
                caption: buildCaption(),
                invoice: invoicePayload,
              }),
            })
              .then((r) => r.json())
              .then((res) => {
                if (res?.ok) {
                  console.log("[whatsapp] Cloud PDF sent", res.idMessage);
                } else {
                  console.warn("[whatsapp] Cloud PDF send failed", res);
                }
              })
              .catch((e) =>
                console.warn("[whatsapp] Cloud PDF send network error", e)
              );
          } else {
            sendViaWhatsAppCloud({
              phone: trimmedPhone,
              message,
            }).then((res) => {
              if (res.ok) {
                console.log("[whatsapp] Cloud API sent", res.idMessage);
              } else {
                console.warn("[whatsapp] Cloud API send failed", res);
              }
            });
          }
        } else if (settings.whatsappCloudEnabled && !useCloud) {
          console.warn(
            "[whatsapp] Cloud API enabled but credentials missing — skipping send (no tab opened)"
          );
        } else if (settings.greenApiEnabled) {
          // Hard kill-switch: never open a tab when this toggle is on.
          if (!useGreen) {
            console.warn(
              "[whatsapp] Green API enabled but credentials missing — skipping send (no tab opened)"
            );
          } else if (settings.sendAsPdf) {
            // PDF mode: caption goes alongside the PDF attachment. Templates
            // never reference a receipt link — the PDF itself is the receipt.
            const pdfCaption = substitute(settings.messageTemplate, {
              customerName: customerName.trim() || fallbackName,
              customerPhone: trimmedPhone,
              invoiceId: result.invoiceId,
              invoiceCode: result.invoiceId.slice(-8).toUpperCase(),
              totalPrice: fmt(total),
              productNames: lines.map((l) => l.product.name).join("، "),
              date: saleDate.toLocaleDateString(
                locale === "en" ? "en-EG" : "ar-EG",
                { numberingSystem: "latn" } as Intl.DateTimeFormatOptions,
              ),
              shopName: settings.shopName,
              shopPhone: settings.shopPhone,
            })
              .replace(/\n{3,}/g, "\n\n")
              .trim();
            // Send as PDF attachment via Green API sendFileByUpload
            const invoicePayload = {
              invoiceId: result.invoiceId,
              saleDate: saleDate.toISOString(),
              customerName: customerName.trim() || undefined,
              customerPhone: trimmedPhone,
              lines: lines.map((l) => ({
                productName: l.product.name,
                brand: l.product.brand,
                quantity: l.quantity,
                pricePerUnit: l.pricePerUnit,
                subtotal: l.quantity * l.pricePerUnit,
                lineDiscountAmount: calcLineDiscount(
                  l.quantity,
                  l.pricePerUnit,
                  l.lineDiscountType,
                  l.lineDiscountValue
                ),
              })),
              cartSubtotal: cartSubtotalGross,
              orderDiscountAmount,
              totalPrice: total,
              note: note || undefined,
              shopName: settings.shopName,
              shopPhone: settings.shopPhone,
              // Receipt identity + per-row visibility toggles — sent as-is;
              // the PDF renderer applies the toggles so a hidden row is
              // omitted from the attachment the customer receives.
              shopAddress: settings.receiptAddress,
              slogan: settings.receiptSlogan,
              taxRegistration: settings.receiptTaxRegistration,
              taxCardNumber: settings.receiptTaxCardNumber,
              returnPolicy: settings.receiptReturnPolicy,
              referencePrefix: settings.receiptReferencePrefix,
              showAddress: settings.receiptShowAddress,
              showSlogan: settings.receiptShowSlogan,
              showTaxInfo: settings.receiptShowTaxInfo,
              showReturnPolicy: settings.receiptShowReturnPolicy,
              blockAlignments: settings.receiptBlockAlignments,
            };
            fetch("/api/whatsapp/send-pdf", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                phone: trimmedPhone,
                caption: pdfCaption,
                invoice: invoicePayload,
              }),
            })
              .then((r) => r.json())
              .then((res) => {
                if (res?.ok) {
                  console.log("[whatsapp] PDF sent", res.idMessage);
                } else {
                  console.warn("[whatsapp] PDF send failed", res);
                }
              })
              .catch((e) => console.warn("[whatsapp] PDF send network error", e));
          } else {
            sendViaGreenApi({
              phone: trimmedPhone,
              message,
            }).then((res) => {
              if (res.ok) {
                console.log("[whatsapp] Green API sent", res.idMessage);
              } else {
                console.warn("[whatsapp] Green API send failed", res);
              }
            });
          }
        } else if (settings.autoOpenWhatsApp) {
          const url = buildWhatsAppLink(trimmedPhone, message);
          if (url) window.open(url, "_blank", "noopener,noreferrer");
        }
      }

      // Reset form
      setCart([]);
      setSelectedProduct(null);
      setQuantity(1);
      setPricePerUnit(0);
      setLineDiscountValue(0);
      setOrderDiscountValue(0);
      setNote("");
      setUseCustomDate(false);
      setCustomDate(localToday());
      setCustomerName("");
      setCustomerPhone("");
      setSubmitTried(false);
      setLastCollectionStatus(
        result.synced ? result.collectionStatus : digitalSelected ? "pending" : null,
      );
      // A new pending transfer: refresh the inbox, the nav count and totals.
      if (result.synced && result.collectionStatus) void invalidateAfterDecision(queryClient);
      resetPayment();
      onSuccess();
    } catch (error: any) {
      if (error instanceof ApiError && error.fields.length > 0) {
        setServerFields(apiFieldErrors(error.body, dict as unknown as ValidationDict, locale, saleFieldForPath));
      }
      // ApiError.message is the server's localised text for VALIDATION_ERROR.
      const code = error?.message;
      // Partial: the keys ship in packages/i18n with this change; a build
      // against an older dictionary falls back to the server code.
      const errs = t.errors as typeof t.errors &
        Partial<Record<"priceOverrideForbidden" | "backdateForbidden" | "oversellForbidden", string>>;
      alert(
        code === "PRICE_OVERRIDE_FORBIDDEN"
          ? errs.priceOverrideForbidden ?? code
          : code === "BACKDATE_FORBIDDEN"
            ? errs.backdateForbidden ?? code
            : code === "OVERSELL_FORBIDDEN"
              ? errs.oversellForbidden ?? code
              : code === "SALE_DATE_IN_FUTURE"
                ? t.errors.futureDate
                : code,
      );
    }
  };

  const handlePrint = () => {
    if (lastInvoice && onPrintLastInvoice) {
      onPrintLastInvoice(lastInvoice);
    }
  };


  // No live product list and the request is failing: the read-only offline
  // catalogue instead of the cart. Nothing below (cart, add, submit) renders,
  // so no sale and no stock change can come from cached data (A-5).
  if (catalog.mode === "offline" || (catalog.mode === "unavailable" && catalog.reason !== "checking")) {
    return <OfflineCatalogPanel catalog={catalog} />;
  }

  return (
    <div className="bg-white rounded-xl p-5 shadow-sm border border-border">
      <div className="flex items-center justify-between mb-4">
        <h3 className="font-semibold">{t.title}</h3>
        {cart.length > 0 && (
          <span className="text-xs px-2 py-1 rounded-full bg-accent-light text-accent font-medium">
            {t.itemsInCart.replace("{n}", String(cart.length))}
          </span>
        )}
      </div>

      <div className="space-y-4">
        <ProductSearchSelect
          value={selectedProduct}
          onChange={setSelectedProduct}
          onScan={handleScanProduct}
        />

        {!selectedProduct && cart.length === 0 && recentProducts.length > 0 && (
          <div>
            <p className="text-xs text-text-secondary mb-2">{t.recentLabel}</p>
            <div className="flex flex-wrap gap-2">
              {recentProducts.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSelectedProduct(p)}
                  className="px-3 py-1.5 rounded-full text-xs bg-accent-light text-accent hover:bg-accent hover:text-white transition-colors"
                >
                  {p.name}
                </button>
              ))}
            </div>
          </div>
        )}

        {selectedProduct && (
          <div className="space-y-3 p-3 rounded-lg border border-border">
            <p className="text-sm text-text-secondary">
              {t.available.replace("{n}", String(remainingStockForCurrent))}
            </p>

            <NumberInput
              id="sale-line-qty"
              label={t.fields.quantity}
              spec={qtySpec}
              value={qtyDraft.raw}
              onValueChange={qtyDraft.onChange}
              showError={submitTried}
              error={
                !qtyErr && quantity > remainingStockForCurrent
                  ? t.fields.maxQuantity.replace("{n}", String(remainingStockForCurrent))
                  : undefined
              }
            />

            <NumberInput
              id="sale-line-price"
              label={t.fields.pricePerUnit}
              spec={priceSpec}
              value={priceDraft.raw}
              onValueChange={priceDraft.onChange}
              showError={submitTried}
              // SEC-06: the list price, unless the owner granted override_price.
              readOnly={!canOverridePrice}
              disabled={!canOverridePrice}
            />

            <div className="space-y-2 p-3 bg-gray-50 rounded-lg border border-gray-100">
              <p className="text-xs font-medium text-text-secondary">{t.fields.lineDiscount}</p>
              <div className="flex rounded-lg overflow-hidden border border-border">
                <button
                  type="button"
                  onClick={() => setLineDiscountType("percentage")}
                  className={`flex-1 flex items-center justify-center gap-1 py-1.5 text-xs ${
                    lineDiscountType === "percentage"
                      ? "bg-accent text-white"
                      : "bg-white text-text-secondary"
                  }`}
                >
                  <Percent className="w-3 h-3" />
                  {t.fields.percent}
                </button>
                <button
                  type="button"
                  onClick={() => setLineDiscountType("fixed")}
                  className={`flex-1 flex items-center justify-center gap-1 py-1.5 text-xs ${
                    lineDiscountType === "fixed"
                      ? "bg-accent text-white"
                      : "bg-white text-text-secondary"
                  }`}
                >
                  <DollarSign className="w-3 h-3" />
                  {t.fields.amount}
                </button>
              </div>
              <NumberInput
                id="sale-line-discount"
                label={lineDiscountType === "percentage" ? t.fields.discountPercent : t.fields.discountAmount}
                spec={lineDiscSpec}
                value={lineDiscDraft.raw}
                onValueChange={lineDiscDraft.onChange}
                placeholder="0"
                showError={submitTried}
              />
            </div>

            <button
              type="button"
              onClick={handleAddToCart}
              disabled={!canAddCurrentLine || lineDraftInvalid}
              className="w-full flex items-center justify-center gap-2 py-2 rounded-lg bg-accent-light text-accent hover:bg-accent hover:text-white disabled:opacity-50 disabled:cursor-not-allowed transition-colors text-sm font-medium"
            >
              <Plus className="w-4 h-4" />
              {t.addToCart}
            </button>
          </div>
        )}

        {/* Cart lines */}
        {cart.length > 0 && (
          <div className="border border-border rounded-lg divide-y divide-border">
            {cart.map((line, idx) => {
              const lineSubtotal = line.quantity * line.pricePerUnit;
              const ld = calcLineDiscount(
                line.quantity,
                line.pricePerUnit,
                line.lineDiscountType,
                line.lineDiscountValue
              );
              return (
                <div key={idx} className="flex items-center gap-2 p-3 text-sm">
                  <ShoppingCart className="w-4 h-4 text-text-secondary shrink-0" />
                  <div className="flex-1 min-w-0">
                    <p className="font-medium truncate" dir="auto">{line.product.name}</p>
                    <p className="text-xs text-text-secondary">
                      {line.quantity} × {fmt(line.pricePerUnit)}
                      {ld > 0 && (
                        <span className="text-danger ms-1">
                          {t.lineDiscountInline.replace("{amount}", fmt(ld))}
                        </span>
                      )}
                    </p>
                  </div>
                  <span className="font-bold whitespace-nowrap">
                    {fmt(lineSubtotal - ld)}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleRemoveLine(idx)}
                    className="p-1 text-danger hover:bg-danger-light rounded"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Order-level fields shown once any line exists */}
        {(cart.length > 0 || selectedProduct) && (
          <>
            <div className="space-y-2 p-3 bg-gray-50 rounded-lg border border-gray-100">
              <p className="text-sm font-medium text-text-secondary">
                {t.orderDiscount}
              </p>
              <div className="flex rounded-lg overflow-hidden border border-border">
                <button
                  type="button"
                  onClick={() => setOrderDiscountType("percentage")}
                  className={`flex-1 flex items-center justify-center gap-1 py-1.5 text-xs ${
                    orderDiscountType === "percentage"
                      ? "bg-accent text-white"
                      : "bg-white text-text-secondary"
                  }`}
                >
                  <Percent className="w-3 h-3" />
                  {t.fields.percent}
                </button>
                <button
                  type="button"
                  onClick={() => setOrderDiscountType("fixed")}
                  className={`flex-1 flex items-center justify-center gap-1 py-1.5 text-xs ${
                    orderDiscountType === "fixed"
                      ? "bg-accent text-white"
                      : "bg-white text-text-secondary"
                  }`}
                >
                  <DollarSign className="w-3 h-3" />
                  {t.fields.amount}
                </button>
              </div>
              <NumberInput
                id="sale-order-discount"
                label={orderDiscountType === "percentage" ? t.fields.discountPercent : t.fields.discountAmount}
                spec={orderDiscSpec}
                value={orderDiscDraft.raw}
                onValueChange={orderDiscDraft.onChange}
                placeholder="0"
                showError={submitTried}
                error={serverFields.orderDiscount}
              />
            </div>

            {/* Totals preview */}
            <div className="p-4 bg-accent-light rounded-lg space-y-1 text-sm">
              <div className="flex justify-between">
                <span className="text-text-secondary">{t.totals.subtotal}</span>
                <span>{fmt(cartSubtotalGross)}</span>
              </div>
              {cartLineDiscountTotal > 0 && (
                <div className="flex justify-between text-danger">
                  <span>{t.totals.lineDiscounts}</span>
                  <span>- {fmt(cartLineDiscountTotal)}</span>
                </div>
              )}
              {orderDiscountAmount > 0 && (
                <div className="flex justify-between text-danger">
                  <span>{t.totals.orderDiscount}</span>
                  <span>- {fmt(orderDiscountAmount)}</span>
                </div>
              )}
              {loyaltyPointsAppliedDisplay > 0 && (
                <div className="flex justify-between text-orange-600">
                  <span>
                    {t.totals.loyaltyPoints.replace(
                      "{n}",
                      String(loyaltyPointsAppliedDisplay),
                    )}
                  </span>
                  <span>
                    -{" "}
                    {fmt(
                      Math.round(
                        loyaltyPointsAppliedDisplay *
                          (settings.loyaltyEgpPerPoint || 0) *
                          100,
                      ) / 100,
                    )}
                  </span>
                </div>
              )}
              {loyaltyCreditAppliedDisplay > 0 && (
                <div className="flex justify-between text-success">
                  <span>{t.totals.loyaltyCredit}</span>
                  <span>- {fmt(loyaltyCreditAppliedDisplay)}</span>
                </div>
              )}
              <div className="border-t border-accent/20 pt-1 flex justify-between font-bold">
                <span>{t.totals.total}</span>
                <span className="text-2xl text-accent">{fmt(cartTotal)}</span>
              </div>
              {loyaltyDiscountAmount > 0 && loyaltyClamp.wasTrimmed && (
                <p className="text-[11px] text-orange-700 leading-relaxed pt-1">
                  {t.totals.loyaltyTrimmedNote}
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <CustomerAutocomplete
                field="name"
                label={t.customer.nameLabel}
                placeholder={t.customer.namePlaceholder}
                value={customerName}
                onChange={setCustomerName}
                onPick={handleCustomerPick}
                suggestions={pastCustomers}
                error={fieldErr("customerName", nameErr)}
                showError={submitTried || !!serverFields.customerName}
              />
              <CustomerAutocomplete
                field="phone"
                label={t.customer.phoneLabel}
                placeholder={t.customer.phonePlaceholder}
                value={customerPhone}
                onChange={setCustomerPhone}
                onPick={handleCustomerPick}
                suggestions={pastCustomers}
                // Shown after blur or a submit attempt — not mid-number.
                error={fieldErr("customerPhone", phoneErr)}
                showError={submitTried || !!serverFields.customerPhone}
              />
            </div>

            {/* Loyalty redemption — appears only when programme is enabled
                AND a customer phone has been entered. Shows current
                balances + two inputs to redeem points / apply credit. */}
            {settings.loyaltyEnabled && customerPhone.trim() && (
              <div className="rounded-xl border border-accent-light bg-accent-light/30 p-3 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-text-primary">
                    {t.loyalty.walletLabel}
                  </span>
                  <div className="flex items-center gap-3 tabular-nums">
                    <span>
                      <b className="text-orange-600">{walletPoints}</b> {t.loyalty.pointsSuffix}
                      {walletPoints > 0 && settings.loyaltyEgpPerPoint > 0 && (
                        <span className="text-text-secondary">
                          {" "}
                          (={" "}
                          {fmt(walletPoints * settings.loyaltyEgpPerPoint)}
                          )
                        </span>
                      )}
                    </span>
                    <span className="text-text-secondary">·</span>
                    <span>
                      <b className="text-success">
                        {fmt(walletCredit)}
                      </b>{" "}
                      {t.loyalty.creditSuffix}
                    </span>
                  </div>
                </div>
                {(walletPoints > 0 || walletCredit > 0) && (
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] text-text-secondary mb-0.5">
                        {t.loyalty.redeemPoints}
                      </label>
                      <NumberInput
                        spec={redeemPointsSpec(walletPoints)}
                        value={redeemPointsInput}
                        onValueChange={setRedeemPointsInput}
                        placeholder="0"
                        showError={submitTried}
                        error={serverFields.redeemPoints}
                        errorClassName="mt-0.5 text-[11px] text-danger"
                        className="w-full px-2.5 py-1.5 rounded-md border border-border text-sm focus:outline-none focus:border-accent"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-text-secondary mb-0.5">
                        {t.loyalty.applyCredit}
                      </label>
                      <NumberInput
                        spec={applyCreditSpec(walletCredit)}
                        value={applyCreditInput}
                        onValueChange={setApplyCreditInput}
                        placeholder="0"
                        showError={submitTried}
                        error={serverFields.applyCredit}
                        errorClassName="mt-0.5 text-[11px] text-danger"
                        className="w-full px-2.5 py-1.5 rounded-md border border-border text-sm focus:outline-none focus:border-accent"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            <div>
              <label className="block text-sm font-medium text-text-secondary mb-1.5">
                {t.payment.label}
              </label>
              <div
                className={`grid ${
                  collectionsOn ? "grid-cols-3 sm:grid-cols-5" : "grid-cols-4"
                } gap-1 rounded-lg overflow-hidden border border-border`}
              >
                {methodsFor(collectionsOn).map((m: PaymentMethod) => (
                  <button
                    key={m}
                    type="button"
                    data-testid={`pos-pay-${m}`}
                    aria-pressed={paymentMethod === m}
                    onClick={() => setPaymentMethod(m)}
                    className={`py-2 ${collectionsOn ? "min-h-11" : ""} text-xs font-medium ${
                      paymentMethod === m
                        ? m === "deferred"
                          ? "bg-orange-500 text-white"
                          : "bg-accent text-white"
                        : "bg-white text-text-secondary"
                    }`}
                  >
                    {dict.app.catalog.payment[m]}
                  </button>
                ))}
              </div>
              {digitalSelected && (
                <>
                  <p className="mt-2 text-xs text-text-secondary leading-relaxed">
                    {t.payment.transferNote}
                  </p>
                  <TransferPanel
                    method={paymentMethod as "instapay" | "wallet"}
                    total={cartTotal}
                    accounts={listedAccounts}
                    accountsState={accountsState}
                    canManageAccounts={collections.canManage}
                    value={transfer}
                    onChange={setTransfer}
                    customerPhone={customerPhone}
                    shopName={settings.shopName}
                    errors={transferCheck.errors}
                    warnings={transferCheck.warnings}
                  />
                </>
              )}
              {paymentMethod === "deferred" && (
                <div className="mt-2 rounded-lg border border-orange-200 bg-orange-50/60 p-3 space-y-2">
                  <p className="text-xs text-orange-700 leading-relaxed">
                    {t.payment.deferredNote}
                  </p>
                  <div className="flex items-center gap-2">
                    <label className="text-xs font-medium text-text-secondary shrink-0">
                      {t.payment.partialPaidNow}
                    </label>
                    <NumberInput
                      spec={paidNowSpec(cartTotal)}
                      value={amountPaidNowInput}
                      onValueChange={setAmountPaidNowInput}
                      placeholder="0"
                      // Over the total is an inline error now, not a silent clamp.
                      showError
                      error={serverFields.amountPaidNow}
                      wrapperClassName="flex-1 min-w-0"
                      className="w-full px-3 py-2 rounded-lg border border-orange-300 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-orange-300"
                    />
                    <button
                      type="button"
                      onClick={() => setAmountPaidNowInput(String(cartTotal))}
                      className="shrink-0 text-[11px] font-semibold text-accent hover:underline"
                    >
                      {t.payment.partialPayAll}
                    </button>
                  </div>
                  {(() => {
                    // Display only; an invalid entry is flagged above and
                    // blocks the sale (it is never sent clamped).
                    const paidNow = Math.max(
                      0,
                      Math.min(numberFieldValue(amountPaidNowInput, paidNowSpec(Infinity)) ?? 0, cartTotal),
                    );
                    const balance = Math.max(0, cartTotal - paidNow);
                    return (
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-text-secondary">
                          {t.payment.partialPaidLabel}: {fmt(paidNow)}
                        </span>
                        <span
                          className={`font-semibold ${
                            balance > 0 ? "text-orange-700" : "text-success"
                          }`}
                        >
                          {t.payment.partialBalanceLabel}: {fmt(balance)}
                        </span>
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>

            <Input
              label={t.note.label}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t.note.placeholder}
              maxLength={SALE_LIMITS.noteMax}
              dir="auto"
              error={showErr("note", noteErr)}
            />

            <div className="space-y-2 p-3 bg-gray-50 rounded-lg border border-gray-100">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={useCustomDate}
                  onChange={(e) => setUseCustomDate(e.target.checked)}
                  className="w-4 h-4 accent-accent"
                />
                <Calendar className="w-4 h-4 text-text-secondary" />
                <span className="text-sm font-medium text-text-secondary">
                  {t.backdate.label}
                </span>
              </label>
              {useCustomDate && (
                <>
                  <input
                    type="date"
                    value={customDate}
                    min={minCustomDate}
                    max={todayStr}
                    onChange={(e) => setCustomDate(e.target.value)}
                    aria-invalid={dateErr || serverFields.customDate ? true : undefined}
                    className={`w-full px-3 py-2 rounded-lg border bg-white text-sm ${
                      dateErr || serverFields.customDate ? "border-danger" : "border-border"
                    }`}
                  />
                  {(dateErr || serverFields.customDate) && (
                    <p role="alert" className="text-xs text-danger">
                      {dateErr ?? serverFields.customDate}
                    </p>
                  )}
                </>
              )}
            </div>

            <Button
              onClick={handleSubmit}
              disabled={
                loading ||
                (cart.length === 0 && !canAddCurrentLine) ||
                transferCheck.errors.length > 0
              }
              loading={loading}
              className="w-full"
            >
              {t.submit}
            </Button>

          </>
        )}
      </div>

      {/* Digital collections: the last sale awaits confirmation (shown after
          the form resets, so outside the line-builder block). */}
      {lastCollectionStatus && (
        <div
          data-testid="pos-collection-badge"
          className="mt-4 flex items-start gap-2 rounded-lg border border-orange-200 bg-orange-50/60 p-2.5"
        >
          <CollectionPill status={lastCollectionStatus} />
          <p className="text-[11px] text-text-secondary leading-relaxed">
            {dict.app.collections.pos.resultHint}
          </p>
        </div>
      )}

      {/* Print last invoice */}
      {lastInvoice && (
        <div className="mt-4 pt-4 border-t border-border">
          <Button
            variant="secondary"
            onClick={handlePrint}
            className="w-full flex items-center justify-center gap-2"
          >
            <Printer className="w-5 h-5" />
            {t.printInvoice}
          </Button>
        </div>
      )}
    </div>
  );
}

const EMPTY_IDS: string[] = [];

function issueFor(raw: string, spec: Parameters<typeof parseNumberField>[1]): Issue {
  const r = parseNumberField(raw, spec);
  return r.ok ? null : { code: r.error, min: r.min, max: r.max, decimals: r.decimals };
}
