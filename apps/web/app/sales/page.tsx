"use client";

import { useState, useMemo, useCallback, useEffect, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AppShell } from "@/components/layout/AppShell";
import { useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { useProducts } from "@/hooks/useProducts";
import { SaleForm, type ReceiptSaleData, type ReceiptInvoiceData } from "@/components/sales/SaleForm";
import { PrintOptionsModal } from "@/components/sales/PrintOptionsModal";
import {
  SalesFilters,
  type DateRangeKey,
  type SalesCollectionFilter,
  type SalesSortKey,
} from "@/components/sales/SalesFilters";
import { useCollectionsAccess } from "@/hooks/useCollections";
import { receiptPaymentInfo } from "@/lib/receipt-strings";
import { SalesKpiCards } from "@/components/sales/SalesKpiCards";
import { DayCompareCard } from "@/components/sales/DayCompareCard";
import { SalesChart } from "@/components/sales/SalesChart";
import { TopProductsCard } from "@/components/sales/TopProductsCard";
import { TopCustomersCard } from "@/components/sales/TopCustomersCard";
import { HourHeatmap } from "@/components/sales/HourHeatmap";
import { SalesTable } from "@/components/sales/SalesTable";
import { SaleCard } from "@/components/sales/SaleCard";
import { SalesBulkActions } from "@/components/sales/SalesBulkActions";
import { EditSaleModal } from "@/components/sales/EditSaleModal";
import { ReturnModal } from "@/components/returns/ReturnModal";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import { Toast } from "@/components/ui/Toast";
import { Pagination } from "@/components/ui/Pagination";
import { getInvoiceLinesForReceipt, getSalesHistoryPage, voidSale } from "@/lib/api/sales";
import { browserBoundaries, type SalesHistoryFilters } from "@/lib/sales/history-model";
import { salesToCsv, downloadCsv } from "@/lib/csv";
import { useDictionary } from "@/components/i18n/DictionaryProvider";
import type { Sale, Category, Gender, PaymentMethod } from "@/lib/types";
import { localToday } from "@/lib/forms/dates";

const PAY_VALUES: readonly PaymentMethod[] = ["cash", "instapay", "wallet", "card", "deferred"];
const COLL_VALUES: readonly SalesCollectionFilter[] = ["pending", "confirmed", "rejected", "any"];

export default function SalesPage() {
  const dict = useDictionary();
  return (
    <Suspense
      fallback={
        <AppShell title={dict.app.sales.title}>
          <PageSkeleton rows={8} chart={false} />
        </AppShell>
      }
    >
      <SalesPageInner />
    </Suspense>
  );
}

function rangeToDates(
  range: DateRangeKey,
  customFrom: string,
  customTo: string
): { start: Date | null; end: Date | null } {
  const now = new Date();
  const startOfDay = (d: Date) => {
    const c = new Date(d);
    c.setHours(0, 0, 0, 0);
    return c;
  };
  const endOfDay = (d: Date) => {
    const c = new Date(d);
    c.setHours(23, 59, 59, 999);
    return c;
  };

  switch (range) {
    case "today":
      return { start: startOfDay(now), end: endOfDay(now) };
    case "yesterday": {
      const y = new Date(now);
      y.setDate(now.getDate() - 1);
      return { start: startOfDay(y), end: endOfDay(y) };
    }
    case "7d": {
      const s = new Date(now);
      s.setDate(now.getDate() - 6);
      return { start: startOfDay(s), end: endOfDay(now) };
    }
    case "30d": {
      const s = new Date(now);
      s.setDate(now.getDate() - 29);
      return { start: startOfDay(s), end: endOfDay(now) };
    }
    case "thisMonth":
      return {
        start: startOfDay(new Date(now.getFullYear(), now.getMonth(), 1)),
        end: endOfDay(now),
      };
    case "custom":
      return {
        start: customFrom ? startOfDay(new Date(customFrom)) : null,
        end: customTo ? endOfDay(new Date(customTo)) : null,
      };
    case "all":
    default:
      return { start: null, end: null };
  }
}

function SalesPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const dict = useDictionary();
  const t = dict.app.sales;

  const qc = useQueryClient();
  const { products: _products } = useProducts();

  const [query, setQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<Category | null>(
    (searchParams.get("cat") as Category | null) || null
  );
  const [selectedGender, setSelectedGender] = useState<Gender | null>(
    (searchParams.get("gen") as Gender | null) || null
  );
  const [selectedStatus, setSelectedStatus] = useState<"all" | "sold" | "returned">(
    (searchParams.get("status") as any) || "all"
  );
  const [selectedBrand, setSelectedBrand] = useState<string | null>(
    searchParams.get("brand") || null
  );
  const [dateRange, setDateRange] = useState<DateRangeKey>(
    (searchParams.get("range") as DateRangeKey) || "30d"
  );
  const [customFrom, setCustomFrom] = useState(searchParams.get("from") || "");
  const [customTo, setCustomTo] = useState(searchParams.get("to") || "");
  const [discountOnly, setDiscountOnly] = useState(searchParams.get("disc") === "1");
  const [sort, setSort] = useState<SalesSortKey>(
    (searchParams.get("sort") as SalesSortKey) || "newest"
  );
  // Digital collections (doc 15 spec 12 §4.5): `pay=` / `coll=` filters.
  const { features: collectionFeatures } = useCollectionsAccess();
  const collectionsOn = collectionFeatures.collections;
  const [selectedPay, setSelectedPay] = useState<PaymentMethod | null>(() => {
    const v = searchParams.get("pay");
    return v && (PAY_VALUES as readonly string[]).includes(v) ? (v as PaymentMethod) : null;
  });
  const [selectedCollection, setSelectedCollection] = useState<SalesCollectionFilter | null>(() => {
    const v = searchParams.get("coll");
    return v && (COLL_VALUES as readonly string[]).includes(v) ? (v as SalesCollectionFilter) : null;
  });
  const [page, setPage] = useState(Number(searchParams.get("p") || "1"));
  const [pageSize, setPageSize] = useState(Number(searchParams.get("ps") || "50"));

  const [returnSale, setReturnSale] = useState<Sale | null>(null);
  const [editSale, setEditSale] = useState<Sale | null>(null);
  const [voidSaleData, setVoidSaleData] = useState<Sale | null>(null);
  const [receiptData, setReceiptData] = useState<ReceiptSaleData | null>(null);
  const [invoiceReceipt, setInvoiceReceipt] = useState<ReceiptInvoiceData | null>(null);
  const [printQueue, setPrintQueue] = useState<Sale[]>([]);
  const [toast, setToast] = useState<{ type: "success" | "error"; message: string } | null>(null);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Persist URL state
  useEffect(() => {
    const params = new URLSearchParams();
    if (selectedCategory) params.set("cat", selectedCategory);
    if (selectedGender) params.set("gen", selectedGender);
    if (selectedStatus !== "all") params.set("status", selectedStatus);
    if (selectedBrand) params.set("brand", selectedBrand);
    if (dateRange !== "30d") params.set("range", dateRange);
    if (customFrom) params.set("from", customFrom);
    if (customTo) params.set("to", customTo);
    if (discountOnly) params.set("disc", "1");
    if (selectedPay) params.set("pay", selectedPay);
    if (selectedCollection) params.set("coll", selectedCollection);
    if (sort !== "newest") params.set("sort", sort);
    if (page !== 1) params.set("p", String(page));
    if (pageSize !== 50) params.set("ps", String(pageSize));
    const qs = params.toString();
    // Shallow URL sync (native history API, which the Next router tracks).
    // router.replace() re-fetched the RSC payload on every mount; offline
    // that fetch fails, Next falls back to a full navigation, the service
    // worker serves the cached POS shell again and the page reloaded in a
    // loop (~11 navigations/s). Only write when the URL actually differs.
    const next = qs ? `/sales?${qs}` : "/sales";
    if (`${window.location.pathname}${window.location.search}` !== next) {
      window.history.replaceState(window.history.state, "", next);
    }
  }, [
    selectedCategory,
    selectedGender,
    selectedStatus,
    selectedBrand,
    dateRange,
    customFrom,
    customTo,
    discountOnly,
    selectedPay,
    selectedCollection,
    sort,
    page,
    pageSize,
    router,
  ]);

  const { start, end } = useMemo(
    () => rangeToDates(dateRange, customFrom, customTo),
    [dateRange, customFrom, customTo]
  );

  // Audit 2026-12, final phase (A-4): the table, its filters, sort and paging,
  // the brand list and every card are computed on the server by the code
  // that used to run here (lib/sales/history-model.ts), so opening the POS no
  // longer downloads every sale of the last 60 days. Page 1 always asks for
  // fresh data; later pages repeat page 1's `asOf`, so a sale recorded while
  // someone pages through cannot shift rows between pages.
  const historyFilters = useMemo<SalesHistoryFilters>(
    () => ({
      start: start ? start.getTime() : null,
      end: end ? end.getTime() : null,
      category: selectedCategory,
      gender: selectedGender,
      brand: selectedBrand,
      status: selectedStatus,
      discountOnly,
      collectionsOn,
      pay: collectionsOn ? selectedPay : null,
      collection: collectionsOn ? selectedCollection : null,
      query,
      sort,
    }),
    [start, end, selectedCategory, selectedGender, selectedBrand, selectedStatus, discountOnly, collectionsOn, selectedPay, selectedCollection, query, sort]
  );
  const [frozenAsOf, setFrozenAsOf] = useState<string | null>(null);
  const requestAsOf = page === 1 ? null : frozenAsOf;
  const history = useQuery({
    queryKey: ["sales", "history", historyFilters, page, pageSize, requestAsOf],
    queryFn: () => {
      const b = browserBoundaries(new Date(), 30);
      return getSalesHistoryPage({
        asOf: requestAsOf,
        filters: historyFilters,
        page,
        pageSize,
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
        dayStarts: b.dayStarts,
        dayCompare: b.dayCompare,
      });
    },
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });
  const data = history.data;
  // Offline recovery (A-5): while the history request is failing, try again
  // every 15 s and on the browser's `online` event, so the table and cards
  // come back by themselves when the connection does.
  const historyFailed = history.isError;
  const refetchHistory = history.refetch;
  useEffect(() => {
    if (!historyFailed) return;
    const retry = () => void refetchHistory();
    const timer = setInterval(retry, 15_000);
    window.addEventListener("online", retry);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", retry);
    };
  }, [historyFailed, refetchHistory]);
  useEffect(() => {
    if (!data) return;
    if (data.page !== page) setPage(data.page); // the old clamp-to-last-page effect
    else if (page === 1 && data.asOf !== frozenAsOf) setFrozenAsOf(data.asOf);
  }, [data, page, frozenAsOf]);

  const brands = data?.brands ?? EMPTY_BRANDS;
  const totalMatching = data?.total ?? 0;
  const pagedSales = data?.rows ?? EMPTY_SALES;

  // Ticked rows that still match the filters, in table order — what the
  // bulk bar counts, exports and prints (the page's old `selectedSales`).
  const selectedKey = useMemo(() => [...selectedIds].sort(), [selectedIds]);
  const selection = useQuery({
    queryKey: ["sales", "history-selected", historyFilters, selectedKey, data?.asOf ?? null],
    queryFn: () => {
      const b = browserBoundaries(new Date(), 30);
      return getSalesHistoryPage({
        asOf: data?.asOf ?? null,
        filters: historyFilters,
        page: 1,
        pageSize: 1,
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
        dayStarts: b.dayStarts,
        dayCompare: b.dayCompare,
        selectedIds: selectedKey,
      });
    },
    enabled: selectedKey.length > 0,
    placeholderData: keepPreviousData,
  });
  const selectedSales = selectedKey.length > 0 ? (selection.data?.selected ?? EMPTY_SALES) : EMPTY_SALES;

  const refreshSales = useCallback(async () => {
    setFrozenAsOf(null);
    await qc.invalidateQueries({ queryKey: ["sales"] });
  }, [qc]);

  const toggleSelect = useCallback((sale: Sale) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(sale.id)) next.delete(sale.id);
      else next.add(sale.id);
      return next;
    });
  }, []);

  const toggleSelectAll = useCallback(() => {
    setSelectedIds((prev) => {
      const allOnPage = pagedSales.every((s) => prev.has(s.id));
      const next = new Set(prev);
      if (allOnPage) for (const s of pagedSales) next.delete(s.id);
      else for (const s of pagedSales) next.add(s.id);
      return next;
    });
  }, [pagedSales]);

  const handleCustomerClick = (sale: Sale) => {
    const value = sale.customerPhone || sale.customerName || "";
    if (!value) return;
    setQuery(value);
    setDateRange("all");
    setSelectedStatus("all");
  };
  const handleReturn = (sale: Sale) => setReturnSale(sale);
  const handlePrint = async (sale: Sale) => {
    // If the sale belongs to a multi-line invoice, print the whole invoice
    // (its lines now come from the server: the same window, the same filter).
    if (sale.invoiceId) {
      const lines = await getInvoiceLinesForReceipt(sale.invoiceId, data?.asOf).catch(() => [] as Sale[]);
      if (lines.length > 1) {
        const cartSubtotal = lines.reduce((s, l) => s + l.subtotal, 0);
        const totalPrice = lines.reduce((s, l) => s + l.totalPrice, 0);
        const discountTotal = lines.reduce(
          (s, l) => s + (l.discountAmount || 0),
          0
        );
        setInvoiceReceipt({
          invoiceId: sale.invoiceId,
          saleDate: sale.saleDate,
          lines: lines.map((l) => ({
            productName: l.productName,
            brand: l.brand,
            quantity: l.quantitySold,
            pricePerUnit: l.pricePerUnit,
            subtotal: l.subtotal,
            lineDiscountAmount: l.discountAmount || 0,
          })),
          cartSubtotal,
          orderDiscountAmount: Math.max(0, cartSubtotal - totalPrice - discountTotal),
          totalPrice,
          note: sale.note,
          // A Sale row carries no account: the method row only.
          payment: receiptPaymentInfo(sale.paymentMethod, []),
        });
        return;
      }
    }
    setReceiptData({
      saleId: sale.id,
      productName: sale.productName,
      brand: sale.brand,
      quantity: sale.quantitySold,
      pricePerUnit: sale.pricePerUnit,
      subtotal: sale.subtotal,
      discountType: sale.discountType,
      discountValue: sale.discountValue,
      discountAmount: sale.discountAmount || 0,
      totalPrice: sale.totalPrice,
      saleDate: sale.saleDate,
      payment: receiptPaymentInfo(sale.paymentMethod, []),
    });
  };
  const handleReturnSuccess = async () => {
    // Await the refresh BEFORE the toast so the table + KPIs reflect the
    // return at the moment the success message appears. (The page used to
    // also download every return into a variable nothing read — removed,
    // audit 2026-12, W3.)
    await refreshSales();
    setToast({ type: "success", message: t.toast.returnSuccess });
  };

  const handleVoidConfirm = useCallback(async () => {
    if (!voidSaleData) return;
    try {
      await voidSale(voidSaleData.id);
      // Await refresh BEFORE toast so the row disappears (or shows
      // returned-to-stock state) before the success banner appears.
      await refreshSales();
      setToast({
        type: "success",
        message: voidSaleData.isReturned
          ? t.toast.saleDeleted
          : t.toast.saleDeletedRestocked,
      });
    } catch (e: any) {
      setToast({ type: "error", message: e.message || t.toast.deleteFailed });
    } finally {
      setVoidSaleData(null);
    }
  }, [voidSaleData, t.toast, refreshSales]);

  const handleBulkExport = useCallback(() => {
    if (selectedSales.length === 0) return;
    const csv = salesToCsv(selectedSales);
    const date = localToday();
    downloadCsv(`sales-selected-${date}.csv`, csv);
  }, [selectedSales]);

  // Print all selected sequentially: enqueue and process via printQueue + receiptData
  const handlePrintAll = useCallback(() => {
    if (selectedSales.length === 0) return;
    const valid = selectedSales.filter((s) => !s.isReturned);
    if (valid.length === 0) {
      setToast({ type: "error", message: t.toast.nothingToPrint });
      return;
    }
    setPrintQueue(valid);
  }, [selectedSales, t.toast.nothingToPrint]);

  // Drive the print queue: when receiptData closes, advance
  useEffect(() => {
    if (!receiptData && printQueue.length > 0) {
      const [next, ...rest] = printQueue;
      setReceiptData({
        saleId: next.id,
        productName: next.productName,
        brand: next.brand,
        quantity: next.quantitySold,
        pricePerUnit: next.pricePerUnit,
        subtotal: next.subtotal,
        discountType: next.discountType,
        discountValue: next.discountValue,
        discountAmount: next.discountAmount || 0,
        totalPrice: next.totalPrice,
        saleDate: next.saleDate,
      });
      setPrintQueue(rest);
    }
  }, [receiptData, printQueue]);

  const handleResetFilters = () => {
    setSelectedCategory(null);
    setSelectedGender(null);
    setSelectedStatus("all");
    setSelectedBrand(null);
    setDiscountOnly(false);
    setQuery("");
    setDateRange("30d");
    setCustomFrom("");
    setCustomTo("");
  };

  const rangeLabel = t.rangeLabel[dateRange];

  return (
    <AppShell title={t.title}>
      <div className="space-y-4">
        {/* KPIs over the date-ranged sales */}
        {data && <SalesKpiCards kpis={data.kpis} rangeLabel={rangeLabel} />}

        {/* Sale Form */}
        <SaleForm
          onSuccess={async () => {
            // Await the refresh BEFORE the toast so the table + KPIs
            // already show the new sale at the moment the success
            // message appears. Mirrors EditSaleModal's flow.
            await refreshSales();
            setToast({ type: "success", message: t.toast.saleSuccess });
          }}
          onPrintLastSale={setReceiptData}
          onPrintLastInvoice={setInvoiceReceipt}
        />

        {/* History, cards and table: server-computed (A-4). The sale form
            above never waits for them, so the POS opens (and works offline,
            A-5) even when this request is slow or failing. */}
        {history.isPending ? (
          <PageSkeleton rows={8} chart={false} />
        ) : history.isError && !data ? (
          // Offline or the request failed: say so, never "no sales yet".
          <div className="bg-white rounded-xl border border-border p-6 text-center space-y-3" data-testid="sales-history-error">
            <p className="text-sm text-text-secondary">{dict.app.common.errorRetry}</p>
            <button
              onClick={() => void history.refetch()}
              className="px-3 py-1.5 rounded-lg text-sm border border-border hover:text-accent"
            >
              {dict.app.common.retry}
            </button>
          </div>
        ) : (
          <>
        {/* Insights row */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
          <div className="lg:col-span-2">
            {data && <SalesChart dayTotals={data.dayTotals} days={30} />}
          </div>
          {data && <TopProductsCard topProducts={data.topProducts} />}
        </div>
        {data && <TopCustomersCard topCustomers={data.topCustomers} />}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
          <div className="lg:col-span-2">
            {data && <HourHeatmap buckets={data.hours} />}
          </div>
          {data && <DayCompareCard compare={data.dayCompare} />}
        </div>

        {/* Filters */}
        <SalesFilters
          selectedCategory={selectedCategory}
          onCategoryChange={setSelectedCategory}
          selectedGender={selectedGender}
          onGenderChange={setSelectedGender}
          selectedStatus={selectedStatus}
          onStatusChange={setSelectedStatus}
          selectedBrand={selectedBrand}
          onBrandChange={setSelectedBrand}
          brands={brands}
          dateRange={dateRange}
          onDateRangeChange={setDateRange}
          customFrom={customFrom}
          customTo={customTo}
          onCustomFromChange={setCustomFrom}
          onCustomToChange={setCustomTo}
          discountOnly={discountOnly}
          onDiscountOnlyChange={setDiscountOnly}
          sort={sort}
          onSortChange={setSort}
          query={query}
          onQueryChange={setQuery}
          collectionsOn={collectionsOn}
          selectedPay={selectedPay}
          onPayChange={setSelectedPay}
          selectedCollection={selectedCollection}
          onCollectionChange={setSelectedCollection}
        />

        <div className="flex items-center justify-between">
          <button
            onClick={handleResetFilters}
            className="px-3 py-1.5 rounded-lg text-sm text-text-secondary hover:text-accent border border-border bg-white"
          >
            {t.clearFilters}
          </button>
          <span className="text-sm text-text-secondary">
            {t.invoiceCount.replace("{n}", String(totalMatching))}
          </span>
        </div>

        {/* Bulk actions */}
        <SalesBulkActions
          selected={selectedSales}
          onClear={() => setSelectedIds(new Set())}
          onExport={handleBulkExport}
          onPrintAll={handlePrintAll}
        />

        {/* Empty State */}
        {totalMatching === 0 && <EmptyState type="sales" />}

        {/* Desktop Table */}
        {totalMatching > 0 && (
          <div className="hidden md:block">
            <SalesTable
              sales={pagedSales}
              onReturn={handleReturn}
              onPrint={handlePrint}
              onEdit={setEditSale}
              onVoid={setVoidSaleData}
              onCustomerClick={handleCustomerClick}
              selectedIds={selectedIds}
              onToggleSelect={toggleSelect}
              onToggleSelectAll={toggleSelectAll}
            />
          </div>
        )}

        {/* Mobile Cards */}
        {totalMatching > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 md:hidden">
            {pagedSales.map((sale) => (
              <SaleCard
                key={sale.id}
                sale={sale}
                onReturn={handleReturn}
                onPrint={handlePrint}
                onEdit={setEditSale}
                onVoid={setVoidSaleData}
                onCustomerClick={handleCustomerClick}
                selected={selectedIds.has(sale.id)}
                onToggleSelect={toggleSelect}
              />
            ))}
          </div>
        )}

        {totalMatching > 0 && (
          <Pagination
            page={page}
            pageSize={pageSize}
            total={totalMatching}
            onPageChange={setPage}
            onPageSizeChange={(s) => {
              setPageSize(s);
              setPage(1);
            }}
          />
        )}
          </>
        )}
      </div>

      <ReturnModal
        isOpen={!!returnSale}
        onClose={() => setReturnSale(null)}
        sale={returnSale}
        onSuccess={handleReturnSuccess}
        onError={(message) => setToast({ type: "error", message })}
      />

      <EditSaleModal
        isOpen={!!editSale}
        onClose={() => setEditSale(null)}
        sale={editSale}
        onSuccess={async () => {
          // Await the refresh BEFORE the toast so the row reflects the
          // new values at the moment the success message appears.
          // Modal's handleSave awaits this promise, so its loading
          // spinner stays up until the data is in.
          await refreshSales();
          setToast({ type: "success", message: t.toast.saleUpdated });
        }}
      />

      <ConfirmDialog
        isOpen={!!voidSaleData}
        onClose={() => setVoidSaleData(null)}
        onConfirm={handleVoidConfirm}
        title={t.void.title}
        message={
          voidSaleData?.isReturned
            ? t.void.messageReturned
            : t.void.message
                .replace("{n}", String(voidSaleData?.quantitySold || 0))
                .replace("{name}", voidSaleData?.productName || "")
        }
        confirmText={t.void.confirm}
        variant="danger"
      />

      <PrintOptionsModal
        isOpen={!!receiptData || !!invoiceReceipt}
        onClose={() => {
          setReceiptData(null);
          setInvoiceReceipt(null);
        }}
        receiptData={receiptData}
        invoiceData={invoiceReceipt}
        onConfirm={() => {
          setReceiptData(null);
          setInvoiceReceipt(null);
        }}
      />

      {toast && (
        <Toast type={toast.type} message={toast.message} onClose={() => setToast(null)} />
      )}
    </AppShell>
  );
}

const EMPTY_SALES: Sale[] = [];
const EMPTY_BRANDS: string[] = [];
