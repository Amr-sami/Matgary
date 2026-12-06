"use client";

import { use, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Barcode, ChevronRight, Minus, Plus, Search, Trash2, X } from "@/lib/icons";
import { AppShell } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { Toast } from "@/components/ui/Toast";
import { BarcodeScannerModal } from "@/components/scanner/BarcodeScannerModal";
import { useProducts } from "@/hooks/useProducts";
import { resolveScannedSku } from "@/lib/sales/scan-cart";
import { primeBeep } from "@/lib/scanner/beep";
import { can } from "@/lib/permissions";
import type { Product } from "@/lib/types";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { useNumberFieldError } from "@/components/ui/NumberInput";
import {
  numberFieldValue,
  numberInputAttrs,
  parseNumberField,
  sanitizeNumberField,
  type NumberFieldSpec,
} from "@/lib/forms/number-field";
import { numberErrorText } from "@/lib/forms/messages";

/** PUT …/lines/[productId] `countedQty int min0 max1_000_000`. Typed Arabic /
 *  Persian digits are folded (they used to be deleted by `[^\d]`). */
const COUNT_QTY_SPEC: NumberFieldSpec = { kind: "integer", min: 0, max: 1_000_000 };
const countQtyOf = (raw: string): number | undefined => numberFieldValue(raw, COUNT_QTY_SPEC) ?? undefined;
import {
  CountApiError,
  CountStatusBadge,
  countFetch,
  countKeys,
  diffClass,
  fill,
  signed,
  useCountDetail,
  useScopeLabel,
  type CountLine,
} from "@/components/inventory-count/shared";

type Editor = {
  productId: string;
  name: string;
  sku: string | null;
  /** Baseline from the frozen scope; null when the product has no line yet. */
  baselineQty: number | null;
  /** Saved counted value (null = not counted yet). */
  savedQty: number | null;
  qty: string;
  source: "scan" | "manual";
  outOfScope?: { currentQty: number };
};

const NOT_YET_LIMIT = 50;

/**
 * Counting workspace (mirror of mobile inventory-count/[id]/index.tsx).
 * The scan field takes a USB/Bluetooth scanner's keystrokes + Enter (how web
 * POS scanning works here) or a typed name/SKU; the camera button opens the
 * shared BarcodeScannerModal. Scanning the open product again bumps its qty.
 */
export default function InventoryCountPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const dict = useDictionary();
  const t = dict.app.inventoryCount;
  const tc = t.counting;
  const router = useRouter();
  const qc = useQueryClient();
  const { data: session } = useSession();
  const principal = session?.user
    ? { role: session.user.role, permissions: session.user.permissions }
    : null;
  const canView = can(principal, "view_inventory_counts");
  const canManage = can(principal, "manage_inventory_counts");
  const scopeLabel = useScopeLabel();

  const q = useCountDetail(id);
  const { products } = useProducts();

  const scanRef = useRef<HTMLInputElement>(null);
  const qtyRef = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [notFound, setNotFound] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [saving, setSaving] = useState(false);
  // Closes the double-submit gap (Enter + click) before `saving` re-renders.
  const savingRef = useRef(false);
  const locale = useLocale();

  const [editorError, setEditorError] = useState<string | null>(null);
  // Inline parse error for the counted qty (empty is handled by the Save gate).
  const qtyError = useNumberFieldError(editor?.qty || "0", COUNT_QTY_SPEC);
  const [lineFilter, setLineFilter] = useState("");
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [toast, setToast] = useState<{ type: "success" | "error"; message: string } | null>(null);

  const lines = useMemo(() => q.data?.lines ?? [], [q.data]);
  const lineByProduct = useMemo(() => {
    const m = new Map<string, CountLine>();
    for (const l of lines) m.set(l.productId, l);
    return m;
  }, [lines]);

  const matches = useMemo(() => {
    const s = search.trim().toLowerCase();
    if (!s) return [];
    return products
      .filter(
        (p) =>
          p.name.toLowerCase().includes(s) ||
          (p.sku ?? "").toLowerCase().includes(s) ||
          (p.brand ?? "").toLowerCase().includes(s),
      )
      .slice(0, 10);
  }, [products, search]);

  const filteredLines = useMemo(() => {
    const s = lineFilter.trim().toLowerCase();
    if (!s) return lines;
    return lines.filter(
      (l) =>
        (l.productName ?? "").toLowerCase().includes(s) ||
        (l.productSku ?? "").toLowerCase().includes(s),
    );
  }, [lines, lineFilter]);
  const countedLines = filteredLines.filter((l) => l.countedQty !== null);
  const notYetLines = filteredLines.filter((l) => l.countedQty === null);

  const refetch = () => qc.invalidateQueries({ queryKey: countKeys.detail(id) });

  const focusScan = () => setTimeout(() => scanRef.current?.focus(), 0);

  // ── Save / remove ────────────────────────────────────────────────────────
  const saveEditor = async (ed: Editor, force = false): Promise<boolean> => {
    if (savingRef.current) return false;
    const parsed = parseNumberField(ed.qty, COUNT_QTY_SPEC);
    if (!parsed.ok || parsed.value === null) {
      setEditorError(numberErrorText(parsed, dict, locale) ?? tc.saveFailed);
      return false;
    }
    const n = parsed.value;
    savingRef.current = true;
    setSaving(true);
    setEditorError(null);
    try {
      await countFetch(`/api/inventory-counts/${id}/lines/${ed.productId}`, {
        method: "PUT",
        body: JSON.stringify({ countedQty: n, source: ed.source, ...(force ? { force: true } : {}) }),
      });
      await refetch();
      setToast({ type: "success", message: tc.saved });
      return true;
    } catch (err) {
      if (err instanceof CountApiError && err.code === "OUT_OF_SCOPE") {
        const currentQty = Number(err.details?.currentQty ?? 0);
        setEditor({ ...ed, outOfScope: { currentQty }, baselineQty: currentQty });
        return false;
      }
      setEditorError(err instanceof CountApiError && err.serverMessage ? err.serverMessage : tc.saveFailed);
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const commitEditor = async (force = false) => {
    if (!editor) return;
    const ok = await saveEditor(editor, force);
    if (ok) {
      setEditor(null);
      focusScan();
    }
  };

  const removeLine = async () => {
    if (!editor || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await countFetch(`/api/inventory-counts/${id}/lines/${editor.productId}`, { method: "DELETE" });
      await refetch();
      setEditor(null);
      setToast({ type: "success", message: tc.removed });
      focusScan();
    } catch {
      setEditorError(tc.removeFailed);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  // ── Open a product in the editor ─────────────────────────────────────────
  const openProduct = async (
    p: { id: string; name: string; sku: string | null },
    source: "scan" | "manual",
  ) => {
    setSearch("");
    setDropdownOpen(false);
    setNotFound(null);
    setEditorError(null);

    // Scanner-gun counting: scanning the open product again adds one.
    if (editor && editor.productId === p.id && !editor.outOfScope) {
      const n = countQtyOf(editor.qty) ?? 0;
      setEditor({ ...editor, qty: String(Math.min(COUNT_QTY_SPEC.max!, n + 1)), source });
      return;
    }
    // Switching products: keep the pending edit instead of dropping it.
    if (editor && !editor.outOfScope && editor.qty !== String(editor.savedQty ?? "")) {
      const ok = await saveEditor(editor);
      if (!ok) return;
    }

    const line = lineByProduct.get(p.id) ?? null;
    const initial = line?.countedQty ?? (source === "scan" ? 1 : 0);
    setEditor({
      productId: p.id,
      name: p.name,
      sku: p.sku,
      baselineQty: line?.baselineQty ?? null,
      savedQty: line?.countedQty ?? null,
      qty: String(initial),
      source,
    });
    if (source === "manual") setTimeout(() => qtyRef.current?.select(), 0);
  };

  const openLine = (l: CountLine) => {
    if (l.productDeleted) return;
    void openProduct({ id: l.productId, name: l.productName ?? t.deletedProduct, sku: l.productSku }, "manual");
  };

  const fromProduct = (p: Product) => ({ id: p.id, name: p.name, sku: p.sku ?? null });

  // Enter in the scan field: exact SKU/barcode first, then a single name match.
  const resolveCode = (raw: string, viaCamera = false) => {
    const code = raw.trim();
    if (!code) {
      if (editor && !viaCamera) void commitEditor();
      return;
    }
    const r = resolveScannedSku(products, code);
    if (r.kind === "found" || r.kind === "out-of-stock") {
      void openProduct(fromProduct(r.product), "scan");
      return;
    }
    if (r.kind === "multiple") {
      setSearch(code);
      setDropdownOpen(true);
      return;
    }
    const s = code.toLowerCase();
    const byText = products.filter(
      (p) => p.name.toLowerCase().includes(s) || (p.sku ?? "").toLowerCase().includes(s),
    );
    if (byText.length === 1) {
      void openProduct(fromProduct(byText[0]!), "manual");
      return;
    }
    if (byText.length > 1 && !viaCamera) {
      setSearch(code);
      setDropdownOpen(true);
      return;
    }
    setSearch(viaCamera ? "" : code);
    setDropdownOpen(false);
    setNotFound(code);
  };

  const doCancel = async () => {
    setCancelling(true);
    try {
      await countFetch(`/api/inventory-counts/${id}/cancel`, { method: "POST" });
      void qc.invalidateQueries({ queryKey: ["inventory-counts"] });
      router.replace("/inventory-count");
    } catch {
      setToast({ type: "error", message: t.actions.cancelFailed });
      setCancelling(false);
      setCancelOpen(false);
    }
  };

  // ── Render ───────────────────────────────────────────────────────────────
  if (session && !canView) {
    return (
      <AppShell title={t.title}>
        <div className="bg-white rounded-2xl border border-border py-12 text-center">
          <p className="text-text-secondary">{t.forbidden}</p>
        </div>
      </AppShell>
    );
  }

  if (q.isPending) {
    return (
      <AppShell title={t.title}>
        <PageSkeleton rows={6} cards />
      </AppShell>
    );
  }

  if (!q.data) {
    return (
      <AppShell title={t.title}>
        <div className="bg-white rounded-2xl border border-border p-8 text-center">
          <p className="text-text-secondary mb-4">{t.notFound}</p>
          <Link href="/inventory-count" className="text-accent hover:underline">
            {t.backToList}
          </Link>
        </div>
      </AppShell>
    );
  }

  const { count, summary } = q.data;
  const status = count.status;
  const readOnly = status === "completed" || status === "cancelled" || !canManage;
  const title = scopeLabel(count.scopeKind, count.scopeValue);
  const pct = Math.round(Math.min(1, summary.linesCounted / Math.max(1, summary.scopeProductCount)) * 100);

  const editorQty = editor ? countQtyOf(editor.qty) : undefined;
  const editorDiff =
    editor && editor.baselineQty != null && editorQty !== undefined
      ? editorQty - editor.baselineQty
      : null;

  return (
    <AppShell title={title}>
      <div className="space-y-6">
        <nav className="text-sm text-text-secondary flex items-center gap-1">
          <Link href="/inventory-count" className="hover:text-accent">
            {t.title}
          </Link>
          <ChevronRight className="w-4 h-4 rtl:rotate-180" />
          <span className="text-text-primary" dir="auto">{title}</span>
        </nav>

        {/* Header + progress */}
        <div className="bg-white rounded-2xl border border-border p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-2xl font-bold text-text-primary truncate" dir="auto">{title}</h1>
                <CountStatusBadge status={status} />
              </div>
              <p className="text-sm text-text-secondary mt-1">
                {fill(tc.progress, { counted: summary.linesCounted, total: summary.scopeProductCount, pct })}
              </p>
            </div>
            {!readOnly && (
              <div className="flex flex-wrap gap-2 shrink-0">
                <Button
                  onClick={() => router.push(`/inventory-count/${id}/review`)}
                  disabled={summary.linesCounted === 0}
                  data-testid="count-review-btn"
                >
                  {t.actions.review}
                </Button>
                <Button variant="ghost" onClick={() => setCancelOpen(true)} data-testid="count-cancel-btn">
                  {t.actions.cancelCount}
                </Button>
              </div>
            )}
            {status === "completed" && (
              <Link
                href={`/inventory-count/${id}/review`}
                className="inline-flex items-center justify-center px-4 py-2 rounded-lg border border-accent text-accent font-medium hover:bg-accent-light transition-colors"
              >
                {t.report.title}
              </Link>
            )}
          </div>
          <div
            className="h-2 rounded-full bg-gray-100 overflow-hidden"
            role="progressbar"
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div className="h-full bg-accent rounded-full transition-all" style={{ width: `${pct}%` }} />
          </div>
          {(status === "completed" || status === "cancelled") && (
            <p className="text-sm text-text-secondary">
              {fill(tc.readOnly, { status: t.status[status] })}
            </p>
          )}
        </div>

        {/* Scan / search + editor */}
        {!readOnly && (
          <div className="bg-white rounded-2xl border border-border p-5 space-y-4">
            <div className="relative">
              <label htmlFor="count-scan" className="block text-sm font-medium text-text-secondary mb-1.5">
                {tc.scanLabel}
              </label>
              <div className="relative">
                <Search className="absolute start-4 top-1/2 -translate-y-1/2 w-5 h-5 text-text-secondary" />
                <input
                  id="count-scan"
                  ref={scanRef}
                  type="text"
                  autoFocus
                  autoComplete="off"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setDropdownOpen(true);
                    setNotFound(null);
                  }}
                  onFocus={() => setDropdownOpen(true)}
                  onBlur={() => setTimeout(() => setDropdownOpen(false), 150)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      resolveCode(search);
                    } else if (e.key === "Escape") {
                      setSearch("");
                      setDropdownOpen(false);
                    }
                  }}
                  placeholder={tc.scanPlaceholder}
                  className="w-full ps-12 pe-14 py-3 rounded-lg border border-border bg-white focus:outline-none focus:ring-2 focus:ring-accent"
                  data-testid="count-scan-input"
                />
                <button
                  type="button"
                  onClick={() => {
                    primeBeep();
                    setCameraOpen(true);
                  }}
                  aria-label={tc.cameraScan}
                  title={tc.cameraScan}
                  className="absolute end-2 top-1/2 -translate-y-1/2 inline-flex items-center justify-center w-9 h-9 rounded-lg text-accent hover:bg-accent-light/60 transition-colors"
                >
                  <Barcode className="w-5 h-5" />
                </button>
              </div>

              {dropdownOpen && search.trim().length > 0 && (
                <div className="absolute top-full start-0 end-0 mt-1 bg-white border border-border rounded-lg shadow-lg max-h-72 overflow-y-auto z-50">
                  {matches.length === 0 ? (
                    <p className="px-4 py-3 text-sm text-text-secondary">{tc.noMatch}</p>
                  ) : (
                    matches.map((p) => {
                      const line = lineByProduct.get(p.id);
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => void openProduct(fromProduct(p), "manual")}
                          className="w-full px-4 py-3 text-start hover:bg-gray-50 border-b border-border last:border-0"
                        >
                          <p className="font-medium" dir="auto">{p.name}</p>
                          <p className="text-xs text-text-secondary">
                            {[
                              p.sku,
                              line ? fill(tc.system, { n: line.baselineQty }) : null,
                              line?.countedQty != null ? fill(tc.counted, { n: line.countedQty }) : null,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </p>
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>

            {notFound && (
              <div className="rounded-lg bg-warning-light/30 px-4 py-3 text-sm text-text-primary flex items-center justify-between gap-3">
                <span>{fill(tc.notFound, { code: notFound })}</span>
                <button
                  type="button"
                  onClick={() => setNotFound(null)}
                  className="p-1 rounded text-text-secondary hover:bg-gray-100"
                  aria-label={tc.dismiss}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

            {editor && (
              <div className="rounded-xl border border-border p-4 space-y-3" data-testid="count-line-editor">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-text-primary truncate" dir="auto">{editor.name}</p>
                    {editor.sku && <p className="text-xs text-text-secondary" dir="ltr">{editor.sku}</p>}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setEditor(null);
                      setEditorError(null);
                      focusScan();
                    }}
                    className="p-1 rounded text-text-secondary hover:bg-gray-100 shrink-0"
                    aria-label={tc.closeEditor}
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {editor.outOfScope && (
                  <div className="rounded-lg bg-warning-light/30 px-3 py-2 text-sm text-text-primary flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-text-secondary" />
                    <span>{tc.outOfScope}</span>
                  </div>
                )}

                <div className="flex flex-wrap items-end gap-4">
                  <div>
                    <p className="text-xs text-text-secondary">{tc.systemQty}</p>
                    <p className="text-lg font-bold text-text-primary">{editor.baselineQty ?? "—"}</p>
                  </div>
                  <div>
                    <label htmlFor="count-qty" className="block text-xs text-text-secondary mb-1">
                      {tc.countedQty}
                    </label>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        aria-label={tc.decrease}
                        onClick={() =>
                          setEditor({ ...editor, qty: String(Math.max(0, (countQtyOf(editor.qty) ?? 0) - 1)) })
                        }
                        className="w-10 h-10 inline-flex items-center justify-center rounded-lg border border-border hover:bg-gray-50"
                      >
                        <Minus className="w-4 h-4" />
                      </button>
                      <input
                        id="count-qty"
                        ref={qtyRef}
                        {...numberInputAttrs(COUNT_QTY_SPEC)}
                        value={editor.qty}
                        aria-invalid={qtyError ? true : undefined}
                        onChange={(e) => {
                          setEditorError(null);
                          setEditor({ ...editor, qty: sanitizeNumberField(e.target.value, COUNT_QTY_SPEC) });
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void commitEditor(!!editor.outOfScope);
                          }
                        }}
                        className="w-24 h-10 text-center rounded-lg border border-border bg-white focus:outline-none focus:ring-2 focus:ring-accent"
                      />
                      <button
                        type="button"
                        aria-label={tc.increase}
                        onClick={() =>
                          setEditor({ ...editor, qty: String(Math.min(COUNT_QTY_SPEC.max!, (countQtyOf(editor.qty) ?? 0) + 1)) })
                        }
                        className="w-10 h-10 inline-flex items-center justify-center rounded-lg border border-border hover:bg-gray-50"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                  <div>
                    <p className="text-xs text-text-secondary">{tc.difference}</p>
                    <p className={`text-lg font-bold ${diffClass(editorDiff)}`} dir="ltr">
                      {editorDiff == null ? "—" : signed(editorDiff)}
                    </p>
                  </div>
                </div>

                {(editorError || (qtyError && editor.qty !== "")) && (
                  <p role="alert" className="text-sm text-danger">{editorError ?? qtyError}</p>
                )}

                <div className="flex flex-wrap gap-2">
                  {editor.outOfScope ? (
                    <Button onClick={() => void commitEditor(true)} loading={saving} disabled={saving}>
                      {tc.addAnyway}
                    </Button>
                  ) : (
                    <Button onClick={() => void commitEditor()} loading={saving} disabled={saving || editor.qty === "" || !!qtyError}>
                      {tc.save}
                    </Button>
                  )}
                  {editor.savedQty != null && (
                    <Button variant="ghost" onClick={removeLine} disabled={saving}>
                      <Trash2 className="w-4 h-4 me-1" />
                      {tc.remove}
                    </Button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Summary */}
        <div className="grid grid-cols-3 gap-3">
          <div className="bg-white rounded-2xl border border-border p-4">
            <p className="text-xs text-text-secondary">{t.summary.matched}</p>
            <p className="text-2xl font-bold mt-1 text-text-primary">{summary.linesMatched}</p>
          </div>
          <div className="bg-white rounded-2xl border border-border p-4">
            <p className="text-xs text-text-secondary">{t.summary.shortage}</p>
            <p className="text-2xl font-bold mt-1 text-danger">{summary.linesShortage}</p>
          </div>
          <div className="bg-white rounded-2xl border border-border p-4">
            <p className="text-xs text-text-secondary">{t.summary.overage}</p>
            <p className="text-2xl font-bold mt-1 text-success">{summary.linesOverage}</p>
          </div>
        </div>

        {/* Lines */}
        {lines.length > 0 && (
          <input
            type="text"
            value={lineFilter}
            onChange={(e) => setLineFilter(e.target.value)}
            placeholder={tc.filterLines}
            aria-label={tc.filterLines}
            className="w-full px-4 py-2.5 rounded-lg border border-border bg-white focus:outline-none focus:ring-2 focus:ring-accent"
          />
        )}

        {countedLines.length > 0 && (
          <section>
            <h2 className="text-lg font-bold text-text-primary mb-3">
              {fill(tc.countedList, { n: countedLines.length })}
            </h2>
            <LineList lines={countedLines} onOpen={openLine} interactive={!readOnly} />
          </section>
        )}

        {notYetLines.length > 0 && (
          <section>
            <h2 className="text-lg font-bold text-text-primary mb-3">
              {fill(tc.notYetList, { n: notYetLines.length })}
            </h2>
            <LineList lines={notYetLines.slice(0, NOT_YET_LIMIT)} onOpen={openLine} interactive={!readOnly} />
            {notYetLines.length > NOT_YET_LIMIT && (
              <p className="text-xs text-text-secondary mt-2">
                {fill(tc.moreHint, { n: notYetLines.length - NOT_YET_LIMIT })}
              </p>
            )}
          </section>
        )}
      </div>

      <BarcodeScannerModal
        isOpen={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onDetected={(code) => {
          setCameraOpen(false);
          resolveCode(code, true);
        }}
      />

      <ConfirmDialog
        isOpen={cancelOpen}
        onClose={() => !cancelling && setCancelOpen(false)}
        onConfirm={doCancel}
        title={t.actions.cancelTitle}
        message={t.actions.cancelMessage}
        confirmText={t.actions.cancelConfirm}
        variant="danger"
        loading={cancelling}
      />

      {toast && <Toast type={toast.type} message={toast.message} onClose={() => setToast(null)} />}
    </AppShell>
  );
}

function LineList({
  lines,
  onOpen,
  interactive,
}: {
  lines: CountLine[];
  onOpen: (l: CountLine) => void;
  interactive: boolean;
}) {
  const dict = useDictionary();
  const t = dict.app.inventoryCount;
  return (
    <div className="bg-white rounded-2xl border border-border divide-y divide-border">
      {lines.map((l) => {
        const diff = l.countedQty == null ? null : l.countedQty - l.baselineQty;
        const body = (
          <>
            <div className="flex-1 min-w-0">
              <p className="font-medium text-text-primary truncate" dir="auto">
                {l.productName ?? t.deletedProduct}
                {l.addedMidCount && (
                  <span className="ms-2 px-2 py-0.5 rounded-full text-[10px] font-medium bg-gray-100 text-gray-600">
                    {t.counting.addedMidCount}
                  </span>
                )}
              </p>
              <p className="text-xs text-text-secondary">
                {[
                  l.productSku,
                  fill(t.counting.system, { n: l.baselineQty }),
                  l.countedQty != null ? fill(t.counting.counted, { n: l.countedQty }) : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </div>
            {diff != null && (
              <span className={`font-bold shrink-0 ${diffClass(diff)}`} dir="ltr">
                {signed(diff)}
              </span>
            )}
          </>
        );
        return interactive && !l.productDeleted ? (
          <button
            key={l.id}
            type="button"
            onClick={() => onOpen(l)}
            className="w-full p-4 flex items-center gap-3 text-start hover:bg-gray-50 transition-colors"
            data-testid="count-line-row"
          >
            {body}
          </button>
        ) : (
          <div key={l.id} className="p-4 flex items-center gap-3" data-testid="count-line-row">
            {body}
          </div>
        );
      })}
    </div>
  );
}
