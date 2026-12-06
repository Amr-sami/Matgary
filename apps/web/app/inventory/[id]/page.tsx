"use client";

// /inventory/[id] — product detail. Web twin of the mobile screen
// apps/mobile/src/app/(app)/inventory/[id].tsx: header (photo, name, brand,
// category + stock badges), the four figures (price, cost, qty, stock value),
// an inline ± stock adjustment (POST /api/products/[id]/adjust { delta }),
// details + attributes + tags, and the movement history
// (GET /api/products/[id]/history). Edit reuses EditProductModal.
//
// Reads the shared ["products"] TanStack cache (useProducts) so opening a
// product from the list costs no extra request and both always agree.
// Writes are gated on manage_inventory — the permission both write routes
// enforce — exactly like the mobile screen.

import { use, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronRight,
  History,
  Minus,
  Package,
  Pencil,
  Plus,
  PlusCircle,
  ShoppingCart,
  Undo2,
} from "@/lib/icons";
import { AppShell } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/Button";
import { Badge } from "@/components/ui/Badge";
import { Skeleton } from "@/components/ui/Skeleton";
import { Toast } from "@/components/ui/Toast";
import { EditProductModal } from "@/components/inventory/EditProductModal";
import { useCatalog } from "@/components/catalog-context";
import { useProducts } from "@/hooks/useProducts";
import { useSuppliers } from "@/hooks/useSuppliers";
import { adjustProductQuantity } from "@/lib/api/products";
import { can } from "@/lib/permissions";
import type { Product, ProductHistoryEvent } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { formatCurrency, formatDate, formatDateTime } from "@/lib/i18n/format";
import { useNumberFieldError } from "@/components/ui/NumberInput";
import {
  INT4_MAX,
  numberInputAttrs,
  parseNumberField,
  sanitizeNumberField,
  type NumberFieldSpec,
} from "@/lib/forms/number-field";
import { useSubmitLock } from "@/lib/forms/submit-lock";

/** History rows shown before the first "show more"; each click adds a page. */
const HISTORY_PAGE = 30;

function eventIcon(type: ProductHistoryEvent["type"]) {
  switch (type) {
    case "created":
      return <PlusCircle className="w-4 h-4 text-success" />;
    case "updated":
      return <Pencil className="w-4 h-4 text-accent" />;
    case "restocked":
      return <ArrowUpFromLine className="w-4 h-4 text-success" />;
    case "decreased":
      return <ArrowDownToLine className="w-4 h-4 text-orange-500" />;
    case "sold":
      return <ShoppingCart className="w-4 h-4 text-accent" />;
    case "returned":
      return <Undo2 className="w-4 h-4 text-text-secondary" />;
  }
}

/** Signed whole-unit stock delta ("+3", "-2", "٣", "-۲"). The shared parser
 *  folds Arabic-Indic AND Persian digits; junk is an inline error (the delta
 *  counts as 0, so Apply stays disabled) instead of a silent 0. The bounds are
 *  storage safety only — undefined rule 9 (max delta) stays with the owner. */
const STOCK_DELTA_SPEC: NumberFieldSpec = {
  kind: "integer",
  allowNegative: true,
  min: -INT4_MAX,
  max: INT4_MAX,
};

function parseDelta(s: string): number {
  const r = parseNumberField(s, STOCK_DELTA_SPEC);
  return r.ok && r.value !== null ? r.value : 0;
}

function signed(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

type HistoryState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; events: ProductHistoryEvent[] };

export default function ProductDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = use(params);
  const router = useRouter();
  const dict = useDictionary();
  const locale = useLocale();
  const t = dict.app.detailPages.product;
  const tc = dict.app.detailPages.common;
  const historyEvents = dict.app.inventory.history.events;
  const { data: session } = useSession();
  const principal = session?.user
    ? { role: session.user.role, permissions: session.user.permissions }
    : null;
  // Session still loading → don't hide controls; the API is the authority.
  const canManage = !session?.user || can(principal, "manage_inventory");
  const canSell = !session?.user || can(principal, "record_sales");

  const { products, loading, error, refresh } = useProducts();
  const { categoryLabel } = useCatalog();
  const { data: suppliers } = useSuppliers();
  const product = useMemo(() => products.find((p) => p.id === id) ?? null, [products, id]);

  const [toast, setToast] = useState<{ type: "success" | "error"; message: string } | null>(null);
  // Snapshot on open: EditProductModal re-seeds its form whenever `product`
  // changes identity, so a background refetch must not wipe typed values.
  const [editTarget, setEditTarget] = useState<Product | null>(null);

  // ---- Movement history ----------------------------------------------------
  const [history, setHistory] = useState<HistoryState>({ status: "loading" });
  const [historyLimit, setHistoryLimit] = useState(HISTORY_PAGE);
  const [historyNonce, setHistoryNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setHistory({ status: "loading" });
    (async () => {
      try {
        const res = await fetch(`/api/products/${encodeURIComponent(id)}/history`, {
          cache: "no-store",
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json: {
          data: Array<Omit<ProductHistoryEvent, "createdAt"> & { createdAt: string }>;
        } = await res.json();
        if (cancelled) return;
        setHistory({
          status: "ready",
          events: json.data.map((e) => ({ ...e, createdAt: new Date(e.createdAt) })),
        });
      } catch {
        if (!cancelled) setHistory({ status: "error" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, historyNonce]);

  // ---- Inline ± adjust -----------------------------------------------------
  const [deltaText, setDeltaText] = useState("0");
  const [adjustError, setAdjustError] = useState<string | null>(null);
  const { pending: adjusting, run: runAdjust } = useSubmitLock();

  useEffect(() => {
    setDeltaText("0");
    setAdjustError(null);
    setHistoryLimit(HISTORY_PAGE);
  }, [id]);

  const delta = parseDelta(deltaText);
  const deltaError = useNumberFieldError(deltaText, STOCK_DELTA_SPEC);
  const current = product?.quantity ?? 0;
  const projected = current + delta;
  const step = (by: number) => {
    setAdjustError(null);
    setDeltaText(String(delta + by));
  };
  // A delta of 0 still writes a history row server-side, and the repo clamps
  // a decrease past zero — refuse both here instead of recording a lie.
  const canAdjust = canManage && !!product && delta !== 0 && projected >= 0 && !adjusting;

  const applyAdjust = () => runAdjust(async () => {
    if (!product || !canAdjust) return;
    setAdjustError(null);
    try {
      const next = await adjustProductQuantity(product.id, delta);
      setDeltaText("0");
      setToast({
        type: "success",
        message: dict.app.inventory.toast.qtyAdjusted
          .replace("{name}", product.name)
          .replace("{n}", String(next)),
      });
      await refresh();
      setHistoryNonce((n) => n + 1);
    } catch (e) {
      // The route has no idempotency key and writes before answering, so an
      // unknown failure may already be committed: re-read before a retry.
      setDeltaText("0");
      setAdjustError(
        `${e instanceof Error && e.message ? e.message : dict.app.inventory.toast.qtyAdjustFailed} — ${t.checkQty}`,
      );
      await refresh().catch(() => undefined);
      setHistoryNonce((n) => n + 1);
    }
  });

  if (loading) {
    return (
      <AppShell title={dict.app.inventory.title}>
        <div className="space-y-4">
          <Skeleton className="h-28 w-full rounded-2xl" />
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-20 rounded-2xl" />
            ))}
          </div>
          <Skeleton className="h-48 w-full rounded-2xl" />
        </div>
      </AppShell>
    );
  }

  if (!product) {
    return (
      <AppShell title={dict.app.inventory.title}>
        <div className="bg-white rounded-2xl border border-border p-8 text-center space-y-4">
          <p className="text-text-secondary">{error ? tc.loadFailed : t.notFound}</p>
          <div className="flex justify-center gap-2">
            {error && (
              <Button variant="secondary" onClick={() => void refresh()}>
                {tc.retry}
              </Button>
            )}
            <Link href="/inventory" className="text-accent hover:underline self-center">
              {t.backToList}
            </Link>
          </div>
        </div>
      </AppShell>
    );
  }

  // SEC-09: callers without view_cost get no costPrice → "—" for cost,
  // margin and stock value instead of a fake 0 cost.
  const hasCost = product.costPrice !== undefined;
  const cost = product.costPrice ?? 0;
  const out = product.quantity === 0;
  const low = product.quantity > 0 && product.quantity <= product.lowStockThreshold;
  const margin = product.price - cost;
  const marginPct = product.price > 0 ? Math.round((margin / product.price) * 100) : 0;
  const supplierName =
    suppliers.find((s) => s.id === product.supplierId)?.name ?? product.supplier ?? null;
  const catLabel = categoryLabel(product);
  const attributes = Object.entries(product.attributes ?? {}).filter(
    ([, v]) => typeof v === "string" && v.trim(),
  );
  const imageSrc = product.imageUrl && product.imageUrl.startsWith("/") ? product.imageUrl : null;
  const events = history.status === "ready" ? history.events : [];

  const details: Array<{ label: string; value: string; tone?: string; ltr?: boolean }> = [
    {
      label: t.margin,
      value: hasCost
        ? t.marginValue
            .replace("{amount}", formatCurrency(margin, locale))
            .replace("{pct}", String(marginPct))
        : "—",
      tone: !hasCost ? undefined : margin > 0 ? "text-success" : margin < 0 ? "text-danger" : undefined,
    },
    { label: t.lowStockThreshold, value: String(product.lowStockThreshold) },
    { label: t.category, value: catLabel && catLabel !== "—" ? catLabel : t.uncategorized },
    { label: t.brand, value: product.brand || "—" },
    { label: t.supplier, value: supplierName || "—" },
    { label: t.sku, value: product.sku || "—", ltr: !!product.sku },
    { label: t.location, value: product.location || "—" },
    { label: t.addedOn, value: formatDate(product.createdAt, locale) },
    { label: t.updatedOn, value: formatDate(product.updatedAt, locale) },
  ];

  return (
    <AppShell title={product.name}>
      <div className="space-y-6">
        {/* Breadcrumb */}
        <nav className="text-sm text-text-secondary flex items-center gap-1">
          <Link href="/inventory" className="hover:text-accent">
            {dict.app.inventory.title}
          </Link>
          <ChevronRight className="w-4 h-4 rtl:rotate-180" />
          <span className="text-text-primary truncate" dir="auto">
            {product.name}
          </span>
        </nav>

        {/* Header card */}
        <div className="bg-white rounded-2xl border border-border p-5 flex flex-col md:flex-row gap-4 md:items-center">
          <div className="w-20 h-20 rounded-xl border border-border bg-bg-main flex items-center justify-center shrink-0 overflow-hidden">
            {imageSrc ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={imageSrc} alt={t.photoAlt} className="w-full h-full object-cover" />
            ) : (
              <Package className="w-8 h-8 text-text-secondary" />
            )}
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="text-2xl font-bold text-text-primary" dir="auto">
              {product.name}
            </h1>
            {product.brand && (
              <p className="text-sm text-text-secondary mt-0.5" dir="auto">
                {product.brand}
              </p>
            )}
            <div className="flex flex-wrap gap-2 mt-2">
              {catLabel && catLabel !== "—" && <Badge>{catLabel}</Badge>}
              <Badge variant={out ? "outofstock" : low ? "lowstock" : "sold"}>
                {out ? t.outOfStock : t.pieces.replace("{n}", String(product.quantity))}
              </Badge>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            {canSell && (
              <Button
                onClick={() => router.push(`/sales?preselect=${encodeURIComponent(product.id)}`)}
                disabled={out}
              >
                <ShoppingCart className="w-4 h-4 me-1" />
                {t.sell}
              </Button>
            )}
            {canManage && (
              <Button variant="secondary" onClick={() => setEditTarget(product)}>
                <Pencil className="w-4 h-4 me-1" />
                {t.edit}
              </Button>
            )}
          </div>
        </div>

        {/* Figures */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <Stat label={t.price} value={formatCurrency(product.price, locale)} />
          <Stat label={t.cost} value={hasCost ? formatCurrency(cost, locale) : "—"} />
          <Stat
            label={t.quantity}
            value={String(product.quantity)}
            tone={out || low ? "text-danger" : undefined}
          />
          <Stat label={t.stockValue} value={hasCost ? formatCurrency(cost * product.quantity, locale) : "—"} />
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Inline ± adjust */}
          <section className="bg-white rounded-2xl border border-border p-5">
            <h2 className="text-lg font-bold text-text-primary mb-4">{t.adjustTitle}</h2>
            {canManage ? (
              <div className="space-y-4">
                <div className="flex items-center justify-center gap-3">
                  <button
                    type="button"
                    onClick={() => step(-1)}
                    disabled={adjusting}
                    aria-label={t.decrease}
                    className="w-11 h-11 rounded-lg border border-border text-text-primary hover:border-accent hover:text-accent disabled:opacity-40 flex items-center justify-center"
                  >
                    <Minus className="w-5 h-5" />
                  </button>
                  <input
                    {...numberInputAttrs(STOCK_DELTA_SPEC)}
                    value={deltaText}
                    aria-invalid={deltaError ? true : undefined}
                    onChange={(e) => {
                      setAdjustError(null);
                      // Full keypad (has "−"); digits folded, nothing deleted.
                      setDeltaText(sanitizeNumberField(e.target.value, STOCK_DELTA_SPEC));
                    }}
                    onFocus={(e) => e.target.select()}
                    disabled={adjusting}
                    aria-label={t.quantity}
                    className={cn(
                      "w-24 h-11 text-center text-xl font-bold rounded-lg border border-border bg-white focus:outline-none focus:ring-2 focus:ring-accent",
                      delta > 0 && "text-success",
                      delta < 0 && "text-danger",
                    )}
                  />
                  <button
                    type="button"
                    onClick={() => step(1)}
                    disabled={adjusting}
                    aria-label={t.increase}
                    className="w-11 h-11 rounded-lg border border-border text-text-primary hover:border-accent hover:text-accent disabled:opacity-40 flex items-center justify-center"
                  >
                    <Plus className="w-5 h-5" />
                  </button>
                </div>
                <div className="flex justify-center gap-2">
                  {[-10, -5, 5, 10].map((by) => (
                    <button
                      key={by}
                      type="button"
                      onClick={() => step(by)}
                      disabled={adjusting}
                      className="px-3 py-1.5 rounded-lg border border-border text-sm font-medium text-text-secondary hover:border-accent hover:text-accent disabled:opacity-40"
                      dir="ltr"
                    >
                      {signed(by)}
                    </button>
                  ))}
                </div>
                <div className="flex items-center justify-between text-sm rounded-lg bg-bg-main px-3 py-2">
                  <span className="text-text-secondary">
                    {t.current.replace("{n}", String(current))}
                  </span>
                  <span className={cn("font-bold", projected < 0 ? "text-danger" : "text-text-primary")}>
                    {t.result.replace("{n}", String(Math.max(0, projected)))}
                  </span>
                </div>
                {deltaError && deltaText.trim() !== "" && (
                  <p role="alert" className="text-sm text-danger">{deltaError}</p>
                )}
                {projected < 0 && <p className="text-sm text-danger">{t.belowZero}</p>}
                {adjustError && <p className="text-sm text-danger">{adjustError}</p>}
                <Button
                  className="w-full"
                  onClick={applyAdjust}
                  loading={adjusting}
                  disabled={!canAdjust}
                >
                  {t.apply}
                </Button>
              </div>
            ) : (
              <p className="text-sm text-text-secondary">{t.readOnly}</p>
            )}
          </section>

          {/* Details */}
          <section className="bg-white rounded-2xl border border-border p-5">
            <h2 className="text-lg font-bold text-text-primary mb-3">{t.details}</h2>
            <dl className="divide-y divide-border">
              {details.map((d) => (
                <div key={d.label} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <dt className="text-text-secondary">{d.label}</dt>
                  <dd className={cn("font-medium text-text-primary text-end", d.tone)} dir={d.ltr ? "ltr" : "auto"}>
                    {d.value}
                  </dd>
                </div>
              ))}
            </dl>
            {attributes.length > 0 && (
              <>
                <h3 className="text-sm font-bold text-text-primary mt-4 mb-1">{t.attributes}</h3>
                <dl className="divide-y divide-border">
                  {attributes.map(([key, value]) => (
                    <div key={key} className="flex items-center justify-between gap-3 py-2 text-sm">
                      <dt className="text-text-secondary" dir="auto">{key}</dt>
                      <dd className="font-medium text-text-primary" dir="auto">{value}</dd>
                    </div>
                  ))}
                </dl>
              </>
            )}
            {(product.tags ?? []).length > 0 && (
              <>
                <h3 className="text-sm font-bold text-text-primary mt-4 mb-2">{t.tags}</h3>
                <div className="flex flex-wrap gap-1.5">
                  {(product.tags ?? []).map((tag) => (
                    <span
                      key={tag}
                      className="text-xs px-2 py-0.5 rounded bg-gray-100 text-text-secondary"
                      dir="auto"
                    >
                      #{tag}
                    </span>
                  ))}
                </div>
              </>
            )}
          </section>
        </div>

        {/* Movement history */}
        <section>
          <h2 className="text-lg font-bold text-text-primary mb-3 flex items-center gap-2">
            <History className="w-5 h-5" />
            {t.history}
          </h2>
          {history.status === "loading" ? (
            <div className="bg-white rounded-2xl border border-border divide-y divide-border">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="p-4 flex items-center gap-3">
                  <Skeleton className="h-4 w-4 rounded" />
                  <div className="flex-1 space-y-2">
                    <Skeleton className="h-3 w-1/3" />
                    <Skeleton className="h-3 w-1/2" />
                  </div>
                </div>
              ))}
            </div>
          ) : history.status === "error" ? (
            <div className="bg-white rounded-2xl border border-border p-5 flex items-center justify-between gap-3">
              <p className="text-sm text-danger">{t.historyFailed}</p>
              <Button variant="secondary" size="sm" onClick={() => setHistoryNonce((n) => n + 1)}>
                {tc.retry}
              </Button>
            </div>
          ) : events.length === 0 ? (
            <p className="text-sm text-text-secondary">{t.historyEmpty}</p>
          ) : (
            <>
              <ul className="bg-white rounded-2xl border border-border divide-y divide-border">
                {events.slice(0, historyLimit).map((e) => (
                  <li key={e.id} className="p-4 flex items-start gap-3">
                    <div className="mt-0.5">{eventIcon(e.type)}</div>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between flex-wrap gap-1">
                        <span className="font-medium text-sm">{historyEvents[e.type]}</span>
                        <span className="text-xs text-text-secondary">
                          {formatDateTime(e.createdAt, locale)}
                        </span>
                      </div>
                      <div className="text-xs text-text-secondary mt-0.5">
                        {typeof e.delta === "number" && (
                          <span
                            className={e.delta >= 0 ? "text-success" : "text-orange-600"}
                            dir="ltr"
                          >
                            {signed(e.delta)}
                          </span>
                        )}
                        {typeof e.quantityAfter === "number" && (
                          <span className="ms-2">
                            {dict.app.inventory.history.qtyAfter.replace(
                              "{n}",
                              String(e.quantityAfter),
                            )}
                          </span>
                        )}
                        {e.note && (
                          <span className="ms-2" dir="auto">
                            — {e.note}
                          </span>
                        )}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
              {events.length > historyLimit && (
                <div className="flex justify-center mt-3">
                  <Button
                    variant="secondary"
                    onClick={() => setHistoryLimit((n) => n + HISTORY_PAGE)}
                  >
                    {dict.app.common.showMore}
                  </Button>
                </div>
              )}
            </>
          )}
        </section>
      </div>

      <EditProductModal
        isOpen={!!editTarget}
        onClose={() => setEditTarget(null)}
        product={editTarget}
        onSuccess={async () => {
          await refresh();
          setHistoryNonce((n) => n + 1);
          setToast({ type: "success", message: dict.app.inventory.toast.productUpdated });
        }}
      />

      {toast && <Toast type={toast.type} message={toast.message} onClose={() => setToast(null)} />}
    </AppShell>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="bg-white rounded-2xl border border-border p-4">
      <p className="text-xs text-text-secondary">{label}</p>
      <p className={cn("text-xl font-bold mt-1 text-text-primary", tone)}>{value}</p>
    </div>
  );
}
