"use client";

// /sales/[id] — one invoice. Web twin of apps/mobile/src/app/(app)/sales/[id].tsx.
//
// The route param is a sale LINE id (what GET /api/sales/[id] takes, what the
// sales table links to and what notifications carry). The line names the
// invoice; its sibling lines come from the paginated list anchored one
// millisecond after the line's own timestamp — every line of a cart sale
// shares its saleDate — the same reconstruction the mobile api-client does
// (there is no `/api/sales?invoiceId=`). Owners retry with branchId=all,
// because GET /api/sales/[id] is tenant-wide but the list is branch-scoped.
//
// Actions reuse the sales page's own components: PrintOptionsModal (receipt),
// ShareReceiptButton, ReturnModal, EditSaleModal and the void ConfirmDialog.
// Edit / void are gated on modify_sales and return on manage_returns — the
// permissions PATCH/DELETE /api/sales/[id] and POST /api/returns enforce.

import { use, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { ChevronRight, Pencil, Printer, RotateCcw, Trash2, User } from "@/lib/icons";
import { AppShell } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Skeleton } from "@/components/ui/Skeleton";
import { Toast } from "@/components/ui/Toast";
import { EditSaleModal } from "@/components/sales/EditSaleModal";
import { PrintOptionsModal } from "@/components/sales/PrintOptionsModal";
import { ShareReceiptButton } from "@/components/sales/ShareReceiptButton";
import type { ReceiptInvoiceData, ReceiptSaleData } from "@/components/sales/SaleForm";
import { ReturnModal } from "@/components/returns/ReturnModal";
import { SaleCollectionBadge } from "@/components/collections/SaleCollectionBadge";
import { voidSale } from "@/lib/api/sales";
import { receiptPaymentInfo } from "@/lib/receipt-strings";
import { can } from "@/lib/permissions";
import type { Sale } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { formatCurrency, formatDate, formatTime } from "@/lib/i18n/format";

type SaleApiRow = Omit<Sale, "saleDate" | "returnedAt" | "paidAt" | "partialPaidAt"> & {
  saleDate: string;
  returnedAt?: string;
  paidAt?: string;
  partialPaidAt?: string;
};

function revive(s: SaleApiRow): Sale {
  return {
    ...s,
    saleDate: new Date(s.saleDate),
    returnedAt: s.returnedAt ? new Date(s.returnedAt) : undefined,
    paidAt: s.paidAt ? new Date(s.paidAt) : undefined,
    partialPaidAt: s.partialPaidAt ? new Date(s.partialPaidAt) : undefined,
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

type LoadState =
  | { status: "loading" }
  | { status: "notFound" }
  | { status: "error" }
  | { status: "ready"; line: Sale; lines: Sale[]; complete: boolean };

async function fetchInvoice(id: string, allBranches: boolean): Promise<LoadState> {
  const res = await fetch(`/api/sales/${encodeURIComponent(id)}`, { cache: "no-store" });
  if (res.status === 404) return { status: "notFound" };
  if (!res.ok) return { status: "error" };
  const line = revive(((await res.json()) as { data: SaleApiRow }).data);
  if (!line.invoiceId) return { status: "ready", line, lines: [line], complete: true };

  const anchor = new Date(line.saleDate.getTime() + 1);
  const cursor = `${anchor.toISOString()}:ffffffff-ffff-ffff-ffff-ffffffffffff`;
  const siblings = async (branchId?: "all"): Promise<Sale[]> => {
    const qs = new URLSearchParams({ paginated: "1", limit: "100", cursor });
    if (branchId) qs.set("branchId", branchId);
    const r = await fetch(`/api/sales?${qs}`, { cache: "no-store" });
    if (!r.ok) return [];
    const json: { data: SaleApiRow[] } = await r.json();
    return json.data.filter((s) => s.invoiceId === line.invoiceId).map(revive);
  };
  let lines = await siblings();
  let complete = lines.some((l) => l.id === line.id);
  if (!complete && allBranches) {
    lines = await siblings("all");
    complete = lines.some((l) => l.id === line.id);
  }
  if (!complete) lines = [line, ...lines.filter((l) => l.id !== line.id)];
  return { status: "ready", line, lines, complete };
}

export default function SaleDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const dict = useDictionary();
  const locale = useLocale();
  const t = dict.app.detailPages.sale;
  const tc = dict.app.detailPages.common;
  const tSales = dict.app.sales;
  const { data: session, status: sessionStatus } = useSession();
  const principal = session?.user
    ? { role: session.user.role, permissions: session.user.permissions }
    : null;
  const isOwner = principal?.role === "owner";
  const canModify = can(principal, "modify_sales");
  const canReturn = can(principal, "manage_returns");

  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [toast, setToast] = useState<{ type: "success" | "error"; message: string } | null>(null);
  const [editSale, setEditSale] = useState<Sale | null>(null);
  const [returnSale, setReturnSale] = useState<Sale | null>(null);
  const [voidTarget, setVoidTarget] = useState<Sale | null>(null);
  const [voiding, setVoiding] = useState(false);
  const [receiptData, setReceiptData] = useState<ReceiptSaleData | null>(null);
  const [invoiceReceipt, setInvoiceReceipt] = useState<ReceiptInvoiceData | null>(null);

  const load = useCallback(async () => {
    try {
      setState(await fetchInvoice(id, isOwner));
    } catch {
      setState({ status: "error" });
    }
  }, [id, isOwner]);

  useEffect(() => {
    if (sessionStatus === "loading") return;
    setState({ status: "loading" });
    void load();
  }, [load, sessionStatus]);

  const inv = useMemo(() => {
    if (state.status !== "ready") return null;
    const lines = state.lines;
    const first = lines[0];
    let subtotal = 0;
    let discount = 0;
    let total = 0;
    let netTotal = 0;
    let amountPaid = 0;
    let hasReturn = false;
    let fullyReturned = lines.length > 0;
    for (const l of lines) {
      subtotal += l.subtotal ?? 0;
      discount += l.discountAmount ?? 0;
      total += l.totalPrice ?? 0;
      amountPaid += l.amountPaid ?? 0;
      if (l.isReturned || (l.returnedQuantity ?? 0) > 0) hasReturn = true;
      if (!l.isReturned) {
        fullyReturned = false;
        netTotal += l.totalPrice ?? 0;
      }
    }
    const pick = <K extends keyof Sale>(k: K) => lines.find((l) => l[k])?.[k];
    const paymentMethod = pick("paymentMethod") ?? null;
    return {
      key: first?.invoiceId ?? first?.id ?? id,
      invoiceId: first?.invoiceId ?? null,
      saleDate: lines.reduce((d, l) => (l.saleDate > d ? l.saleDate : d), first.saleDate),
      lines,
      subtotal: round2(subtotal),
      discount: round2(discount),
      total: round2(total),
      netTotal: round2(netTotal),
      amountPaid: round2(amountPaid),
      paymentMethod,
      customerName: pick("customerName") ?? null,
      customerPhone: pick("customerPhone") ?? null,
      note: pick("note") ?? null,
      hasReturn,
      fullyReturned,
      outstanding:
        paymentMethod === "deferred" ? Math.max(0, round2(netTotal - amountPaid)) : 0,
      complete: state.complete,
    };
  }, [state, id]);

  const handlePrint = () => {
    if (!inv) return;
    const printable = inv.lines.filter((l) => !l.isReturned);
    if (printable.length === 0) return;
    const payment = receiptPaymentInfo(inv.paymentMethod, []);
    if (printable.length > 1) {
      const cartSubtotal = printable.reduce((s, l) => s + l.subtotal, 0);
      const totalPrice = printable.reduce((s, l) => s + l.totalPrice, 0);
      const discountTotal = printable.reduce((s, l) => s + (l.discountAmount || 0), 0);
      setInvoiceReceipt({
        invoiceId: inv.invoiceId ?? undefined,
        saleDate: inv.saleDate,
        lines: printable.map((l) => ({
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
        amountPaid: inv.paymentMethod === "deferred" ? inv.amountPaid : undefined,
        note: inv.note ?? undefined,
        payment,
      });
      return;
    }
    const s = printable[0];
    setReceiptData({
      saleId: s.id,
      productName: s.productName,
      brand: s.brand,
      quantity: s.quantitySold,
      pricePerUnit: s.pricePerUnit,
      subtotal: s.subtotal,
      discountType: s.discountType,
      discountValue: s.discountValue,
      discountAmount: s.discountAmount || 0,
      totalPrice: s.totalPrice,
      saleDate: s.saleDate,
      payment,
    });
  };

  const confirmVoid = async () => {
    if (!voidTarget || !inv) return;
    setVoiding(true);
    try {
      await voidSale(voidTarget.id);
      setToast({
        type: "success",
        message: voidTarget.isReturned ? tSales.toast.saleDeleted : tSales.toast.saleDeletedRestocked,
      });
      const remaining = inv.lines.filter((l) => l.id !== voidTarget.id);
      setVoidTarget(null);
      if (remaining.length === 0) {
        router.replace("/sales");
      } else if (voidTarget.id === id) {
        // The URL's own line is gone — re-anchor on a surviving sibling.
        router.replace(`/sales/${remaining[0].id}`);
      } else {
        await load();
      }
    } catch (e) {
      setToast({
        type: "error",
        message: e instanceof Error && e.message ? e.message : tSales.toast.deleteFailed,
      });
    } finally {
      setVoiding(false);
    }
  };

  const paymentLabel = (p: string | null | undefined) =>
    p ? (dict.app.catalog.payment as Record<string, string>)[p] ?? p : "—";

  if (state.status === "loading") {
    return (
      <AppShell title={t.title}>
        <div className="space-y-4">
          <Skeleton className="h-28 w-full rounded-2xl" />
          <Skeleton className="h-64 w-full rounded-2xl" />
        </div>
      </AppShell>
    );
  }

  if (!inv) {
    const notFound = state.status === "notFound";
    return (
      <AppShell title={t.title}>
        <div className="bg-white rounded-2xl border border-border p-8 text-center space-y-4">
          <p className="text-text-secondary">{notFound ? t.notFound : tc.loadFailed}</p>
          <div className="flex justify-center gap-3">
            {!notFound && (
              <Button variant="secondary" onClick={() => void load()}>
                {tc.retry}
              </Button>
            )}
            <Link href="/sales" className="text-accent hover:underline self-center">
              {t.backToList}
            </Link>
          </div>
        </div>
      </AppShell>
    );
  }

  const returnedAmount = Math.max(0, round2(inv.total - inv.netTotal));
  const customerLabel = inv.customerName?.trim() || inv.customerPhone || null;
  const printableCount = inv.lines.filter((l) => !l.isReturned).length;
  const firstLine = inv.lines[0];

  return (
    <AppShell title={`${t.title} ${inv.invoiceId ?? ""}`.trim()}>
      <div className="space-y-6">
        {/* Breadcrumb */}
        <nav className="text-sm text-text-secondary flex items-center gap-1">
          <Link href="/sales" className="hover:text-accent">
            {tSales.title}
          </Link>
          <ChevronRight className="w-4 h-4 rtl:rotate-180" />
          <span className="text-text-primary" dir="ltr">
            {inv.invoiceId ?? t.title}
          </span>
        </nav>

        {/* Header card */}
        <div className="bg-white rounded-2xl border border-border p-5 flex flex-col md:flex-row gap-4 md:items-center">
          <div className="flex-1 min-w-0">
            <p className="text-xs text-text-secondary">{t.invoiceNo}</p>
            <h1 className="text-2xl font-bold text-text-primary font-mono" dir="ltr">
              {inv.invoiceId ?? inv.key.slice(0, 8)}
            </h1>
            <p className="text-sm text-text-secondary mt-1">
              {formatDate(inv.saleDate, locale)} · <span dir="ltr">{formatTime(inv.saleDate, locale)}</span>
            </p>
            <div className="flex flex-wrap gap-2 mt-2">
              <Badge variant={inv.paymentMethod === "deferred" ? "lowstock" : "other"}>
                {paymentLabel(inv.paymentMethod)}
              </Badge>
              {inv.fullyReturned ? (
                <Badge variant="returned">{tSales.status.returned}</Badge>
              ) : inv.hasReturn ? (
                <Badge variant="lowstock">{t.partialReturn}</Badge>
              ) : (
                <Badge variant="sold">{tSales.status.sold}</Badge>
              )}
              {inv.paymentMethod === "deferred" &&
                (inv.outstanding > 0 ? (
                  <Badge variant="outofstock">
                    {t.remainingBadge.replace("{amount}", formatCurrency(inv.outstanding, locale))}
                  </Badge>
                ) : (
                  <Badge variant="sold">{t.paidInFull}</Badge>
                ))}
              {firstLine && <SaleCollectionBadge sale={firstLine} />}
            </div>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0 items-center">
            {printableCount > 0 && (
              <Button onClick={handlePrint}>
                <Printer className="w-4 h-4 me-1" />
                {t.printReceipt}
              </Button>
            )}
            {printableCount === 1 && (
              <ShareReceiptButton sale={inv.lines.find((l) => !l.isReturned)!} variant="row" />
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Lines + totals */}
          <section className="lg:col-span-2 bg-white rounded-2xl border border-border overflow-hidden">
            <h2 className="text-lg font-bold text-text-primary px-5 pt-5 pb-3">{t.items}</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-text-secondary border-y border-border bg-gray-50">
                    <th className="text-start px-5 py-2.5 font-medium">{t.colProduct}</th>
                    <th className="text-end px-5 py-2.5 font-medium">{t.colAmount}</th>
                    {(canModify || canReturn) && (
                      <th className="text-end px-5 py-2.5 font-medium">
                        <span className="sr-only">{t.lineActions}</span>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {inv.lines.map((l) => (
                    <tr key={l.id}>
                      <td className="px-5 py-3 align-top">
                        <Link
                          href={`/inventory/${l.productId}`}
                          className={cn(
                            "font-medium text-text-primary hover:text-accent",
                            l.isReturned && "line-through text-text-secondary",
                          )}
                          dir="auto"
                        >
                          {l.productName}
                        </Link>
                        {l.brand && (
                          <p className="text-xs text-text-secondary" dir="auto">
                            {l.brand}
                          </p>
                        )}
                        <p className="text-xs text-text-secondary mt-0.5">
                          {t.qtyAtPrice
                            .replace("{qty}", String(l.quantitySold))
                            .replace("{price}", formatCurrency(l.pricePerUnit, locale))}
                        </p>
                        {(l.discountAmount ?? 0) > 0 && (
                          <p className="text-xs text-danger">
                            {t.discount}: −{formatCurrency(l.discountAmount ?? 0, locale)}
                          </p>
                        )}
                        {(l.isReturned || (l.returnedQuantity ?? 0) > 0) && (
                          <p className="text-xs text-danger font-medium">
                            {t.returnedQty.replace(
                              "{n}",
                              String(l.returnedQuantity ?? l.quantitySold),
                            )}
                          </p>
                        )}
                      </td>
                      <td
                        className={cn(
                          "px-5 py-3 text-end font-bold align-top whitespace-nowrap",
                          l.isReturned && "line-through text-text-secondary",
                        )}
                      >
                        {formatCurrency(l.totalPrice, locale)}
                      </td>
                      {(canModify || canReturn) && (
                        <td className="px-5 py-3 align-top">
                          <div className="flex items-center justify-end gap-1">
                            {canModify && (
                              <button
                                type="button"
                                onClick={() => setEditSale(l)}
                                disabled={l.isReturned}
                                className="p-1.5 rounded-lg text-text-secondary hover:text-accent disabled:opacity-30"
                                title={tSales.table.actions.edit}
                                aria-label={tSales.table.actions.edit}
                              >
                                <Pencil className="w-4 h-4" />
                              </button>
                            )}
                            {canReturn && (
                              <button
                                type="button"
                                onClick={() => setReturnSale(l)}
                                disabled={l.isReturned}
                                className="p-1.5 rounded-lg text-danger hover:opacity-70 disabled:opacity-30"
                                title={tSales.table.actions.return}
                                aria-label={tSales.table.actions.return}
                              >
                                <RotateCcw className="w-4 h-4" />
                              </button>
                            )}
                            {canModify && (
                              <button
                                type="button"
                                onClick={() => setVoidTarget(l)}
                                className="p-1.5 rounded-lg text-text-secondary hover:text-danger"
                                title={tSales.table.actions.void}
                                aria-label={tSales.table.actions.void}
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!inv.complete && inv.invoiceId && (
              <p className="px-5 pt-3 text-xs text-orange-700">{t.linesIncomplete}</p>
            )}
            <dl className="px-5 py-4 mt-2 border-t border-border space-y-1.5 text-sm">
              {inv.discount > 0 && (
                <>
                  <TotalRow label={t.subtotal} value={formatCurrency(inv.subtotal, locale)} />
                  <TotalRow label={t.discount} value={`−${formatCurrency(inv.discount, locale)}`} />
                </>
              )}
              <TotalRow label={t.total} value={formatCurrency(inv.total, locale)} strong />
              {returnedAmount > 0 && (
                <>
                  <TotalRow
                    label={t.returned}
                    value={`−${formatCurrency(returnedAmount, locale)}`}
                    tone="text-danger"
                  />
                  <TotalRow label={t.net} value={formatCurrency(inv.netTotal, locale)} strong />
                </>
              )}
            </dl>
          </section>

          <div className="space-y-6">
            {/* Payment */}
            <section className="bg-white rounded-2xl border border-border p-5">
              <h2 className="text-lg font-bold text-text-primary mb-3">{t.payment}</h2>
              <dl className="space-y-1.5 text-sm">
                <TotalRow label={t.paymentMethod} value={paymentLabel(inv.paymentMethod)} />
                {inv.paymentMethod === "deferred" && (
                  <>
                    <TotalRow label={t.paid} value={formatCurrency(inv.amountPaid, locale)} />
                    <TotalRow
                      label={t.remaining}
                      value={formatCurrency(inv.outstanding, locale)}
                      strong
                      tone={inv.outstanding > 0 ? "text-danger" : undefined}
                    />
                  </>
                )}
              </dl>
              {inv.note && (
                <div className="mt-3 pt-3 border-t border-border">
                  <p className="text-xs text-text-secondary mb-1">{t.notes}</p>
                  <p className="text-sm whitespace-pre-wrap" dir="auto">
                    {inv.note}
                  </p>
                </div>
              )}
            </section>

            {/* Customer */}
            <section className="bg-white rounded-2xl border border-border p-5">
              <h2 className="text-lg font-bold text-text-primary mb-3">{t.customer}</h2>
              {inv.customerPhone ? (
                <Link
                  href={`/customers/${encodeURIComponent(inv.customerPhone)}`}
                  className="flex items-center gap-3 rounded-lg border border-border p-3 hover:border-accent transition-colors"
                  title={t.openCustomer}
                >
                  <User className="w-5 h-5 text-text-secondary shrink-0" />
                  <span className="flex-1 min-w-0">
                    <span className="block font-medium text-text-primary truncate" dir="auto">
                      {customerLabel}
                    </span>
                    {inv.customerName?.trim() && (
                      <span className="block text-xs text-text-secondary" dir="ltr">
                        {inv.customerPhone}
                      </span>
                    )}
                  </span>
                  <ChevronRight className="w-4 h-4 text-text-secondary rtl:rotate-180" />
                </Link>
              ) : (
                <p className="text-sm text-text-secondary" dir="auto">
                  {customerLabel ?? t.walkIn}
                </p>
              )}
            </section>

            {inv.fullyReturned && (
              <p className="text-sm text-text-secondary flex items-center gap-2">
                <RotateCcw className="w-4 h-4" />
                {t.fullyReturned}
              </p>
            )}
          </div>
        </div>
      </div>

      <ReturnModal
        isOpen={!!returnSale}
        onClose={() => setReturnSale(null)}
        sale={returnSale}
        onSuccess={async () => {
          await load();
          setToast({ type: "success", message: tSales.toast.returnSuccess });
        }}
        onError={(message) => setToast({ type: "error", message })}
      />

      <EditSaleModal
        isOpen={!!editSale}
        onClose={() => setEditSale(null)}
        sale={editSale}
        onSuccess={async () => {
          await load();
          setToast({ type: "success", message: tSales.toast.saleUpdated });
        }}
      />

      <ConfirmDialog
        isOpen={!!voidTarget}
        onClose={() => setVoidTarget(null)}
        onConfirm={confirmVoid}
        loading={voiding}
        title={tSales.void.title}
        message={
          voidTarget?.isReturned
            ? tSales.void.messageReturned
            : tSales.void.message
                .replace("{n}", String(voidTarget?.quantitySold || 0))
                .replace("{name}", voidTarget?.productName || "")
        }
        confirmText={tSales.void.confirm}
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

      {toast && <Toast type={toast.type} message={toast.message} onClose={() => setToast(null)} />}
    </AppShell>
  );
}

function TotalRow({
  label,
  value,
  strong,
  tone,
}: {
  label: string;
  value: string;
  strong?: boolean;
  tone?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className={cn("text-text-secondary", strong && "text-text-primary font-bold")}>{label}</dt>
      <dd className={cn("text-text-primary", strong && "font-bold", tone)}>{value}</dd>
    </div>
  );
}
