"use client";

import { use, useMemo, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ChevronRight, Download, ClipboardText, Trash2 } from "@/lib/icons";
import { AppShell } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { PageSkeleton } from "@/components/ui/PageSkeleton";
import { Tabs } from "@/components/ui/Tabs";
import { Toast } from "@/components/ui/Toast";
import { useProducts } from "@/hooks/useProducts";
import { can } from "@/lib/permissions";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { formatCurrency, formatDateTime } from "@/lib/i18n/format";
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
  type CountReport,
} from "@/components/inventory-count/shared";

type Bucket = "shortage" | "overage" | "matched" | "notCounted";

interface ReviewRow {
  key: string;
  productId: string;
  name: string | null;
  sku: string | null;
  system: number;
  counted: number | null;
  diff: number | null;
  value: number | null;
  deleted: boolean;
}

/**
 * Review + confirm (mirror of mobile inventory-count/[id]/review.tsx).
 * Before confirm: differences come from the live lines and the value impact
 * is an estimate at current cost price. After confirm: the authoritative
 * reconciliation report (adjustments + value impact) and the PDF download.
 */
export default function InventoryCountReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const dict = useDictionary();
  const locale = useLocale();
  const t = dict.app.inventoryCount;
  const tr = t.review;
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
  const status = q.data?.count.status;
  const completed = status === "completed";

  const report = useQuery<CountReport>({
    queryKey: countKeys.report(id),
    enabled: !!q.data,
    queryFn: () => countFetch<CountReport>(`/api/inventory-counts/${id}/report`),
  });

  const [bucket, setBucket] = useState<Bucket>("shortage");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [invalidIds, setInvalidIds] = useState<string[]>([]);
  const [removing, setRemoving] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: "success" | "error"; message: string } | null>(null);
  // One key per page visit: a double-click or retry replays, never re-applies.
  const [idempotencyKey] = useState(() =>
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `count-${id}-${Date.now()}`,
  );

  const costById = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of products) if (p.costPrice != null && p.costPrice > 0) m.set(p.id, p.costPrice);
    return m;
  }, [products]);

  // Rows + buckets. Completed counts read the reconciliation report.
  const { buckets, estimate } = useMemo(() => {
    const out: Record<Bucket, ReviewRow[]> = { shortage: [], overage: [], matched: [], notCounted: [] };
    const lines = q.data?.lines ?? [];
    let impact = 0;
    let impactKnown = true;

    if (completed && report.data) {
      for (const l of report.data.lines) {
        const row: ReviewRow = {
          key: l.productId,
          productId: l.productId,
          name: l.productName,
          sku: l.productSku,
          system: l.baselineQty,
          counted: l.countedQty,
          diff: l.adjustment,
          value: l.valueImpact,
          deleted: false,
        };
        out[l.adjustment < 0 ? "shortage" : l.adjustment > 0 ? "overage" : "matched"].push(row);
      }
      for (const l of lines) {
        if (l.countedQty != null) continue;
        out.notCounted.push({
          key: l.id,
          productId: l.productId,
          name: l.productName,
          sku: l.productSku,
          system: l.baselineQty,
          counted: null,
          diff: null,
          value: null,
          deleted: l.productDeleted,
        });
      }
    } else {
      for (const l of lines) {
        const diff = l.countedQty == null ? null : l.countedQty - l.baselineQty;
        const cost = costById.get(l.productId);
        const value = diff != null && cost != null ? diff * cost : null;
        if (diff != null && diff !== 0) {
          if (value == null) impactKnown = false;
          else impact += value;
        }
        const row: ReviewRow = {
          key: l.id,
          productId: l.productId,
          name: l.productName,
          sku: l.productSku,
          system: l.baselineQty,
          counted: l.countedQty,
          diff,
          value: diff === 0 ? 0 : value,
          deleted: l.productDeleted,
        };
        out[diff == null ? "notCounted" : diff < 0 ? "shortage" : diff > 0 ? "overage" : "matched"].push(row);
      }
    }
    return { buckets: out, estimate: impactKnown ? impact : null };
  }, [q.data, report.data, completed, costById]);

  const refreshAll = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: countKeys.detail(id) }),
      qc.invalidateQueries({ queryKey: countKeys.report(id) }),
      qc.invalidateQueries({ queryKey: ["inventory-counts"] }),
    ]);
  };

  const doConfirm = async () => {
    setConfirming(true);
    setConfirmError(null);
    try {
      await countFetch(`/api/inventory-counts/${id}/confirm`, {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
      });
      setInvalidIds([]);
      setConfirmOpen(false);
      await refreshAll();
      // Stock quantities changed — any cached catalog is now stale.
      void qc.invalidateQueries({ queryKey: ["products"] });
      setToast({ type: "success", message: tr.confirmed });
    } catch (err) {
      setConfirmOpen(false);
      if (err instanceof CountApiError && err.code === "COUNT_HAS_INVALID_LINES") {
        const ids = err.details?.invalidProductIds;
        setInvalidIds(Array.isArray(ids) ? ids.map(String) : []);
      } else if (err instanceof CountApiError && err.code === "ALREADY_CONFIRMED") {
        await refreshAll();
      } else {
        setConfirmError(tr.confirmFailed);
      }
    } finally {
      setConfirming(false);
    }
  };

  const removeInvalid = async (productId: string) => {
    setRemoving(productId);
    try {
      await countFetch(`/api/inventory-counts/${id}/lines/${productId}`, { method: "DELETE" });
      setInvalidIds((prev) => prev.filter((x) => x !== productId));
      await refreshAll();
      setToast({ type: "success", message: t.counting.removed });
    } catch {
      setToast({ type: "error", message: t.counting.removeFailed });
    } finally {
      setRemoving(null);
    }
  };

  if (session && !canView) {
    return (
      <AppShell title={tr.title}>
        <div className="bg-white rounded-2xl border border-border py-12 text-center">
          <p className="text-text-secondary">{t.forbidden}</p>
        </div>
      </AppShell>
    );
  }

  if (q.isPending) {
    return (
      <AppShell title={tr.title}>
        <PageSkeleton rows={6} cards />
      </AppShell>
    );
  }

  if (!q.data) {
    return (
      <AppShell title={tr.title}>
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
  const title = scopeLabel(count.scopeKind, count.scopeValue);
  const header = report.data?.header;
  const shortageN = completed && report.data ? report.data.summary.linesShortage : summary.linesShortage;
  const overageN = completed && report.data ? report.data.summary.linesOverage : summary.linesOverage;
  const matchedN = completed && report.data ? report.data.summary.linesMatched : summary.linesMatched;
  const net = completed && report.data ? report.data.summary.netAdjustment : summary.netAdjustment;
  const impact = completed ? (report.data?.summary.financialImpact ?? null) : estimate;
  const canConfirm = canManage && !completed && status !== "cancelled";
  const rows = buckets[bucket];
  const pdfHref = `/api/inventory-counts/${id}/report.pdf?locale=${locale}`;

  return (
    <AppShell title={tr.title}>
      <div className="space-y-6">
        <nav className="text-sm text-text-secondary flex items-center gap-1 flex-wrap">
          <Link href="/inventory-count" className="hover:text-accent">
            {t.title}
          </Link>
          <ChevronRight className="w-4 h-4 rtl:rotate-180" />
          <Link href={`/inventory-count/${id}`} className="hover:text-accent" dir="auto">
            {title}
          </Link>
          <ChevronRight className="w-4 h-4 rtl:rotate-180" />
          <span className="text-text-primary">{tr.title}</span>
        </nav>

        {/* Header */}
        <div className="bg-white rounded-2xl border border-border p-5 flex flex-col md:flex-row gap-4 md:items-center">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-bold text-text-primary truncate" dir="auto">{title}</h1>
              <CountStatusBadge status={count.status} />
            </div>
            <p className="text-sm text-text-secondary mt-1">
              {fill(tr.subtitle, { counted: summary.linesCounted, total: summary.scopeProductCount })}
            </p>
            {header && (
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-secondary mt-2">
                <span dir="ltr">{header.ref}</span>
                <span dir="auto">
                  {fill(tr.startedBy, {
                    name: header.createdByName ?? "—",
                    date: formatDateTime(header.createdAt, locale),
                  })}
                </span>
                {header.confirmedAt && (
                  <span dir="auto">
                    {fill(tr.confirmedBy, {
                      name: header.confirmedByName ?? "—",
                      date: formatDateTime(header.confirmedAt, locale),
                    })}
                  </span>
                )}
              </div>
            )}
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            {canConfirm && (
              <>
                <Link
                  href={`/inventory-count/${id}`}
                  className="inline-flex items-center justify-center px-4 py-2 rounded-lg border border-accent text-accent font-medium hover:bg-accent-light transition-colors"
                >
                  {tr.backToCount}
                </Link>
                <Button
                  onClick={() => setConfirmOpen(true)}
                  disabled={summary.linesCounted === 0 || confirming}
                  loading={confirming}
                  data-testid="count-confirm-btn"
                >
                  {tr.confirmCount}
                </Button>
              </>
            )}
            {completed && (
              <a
                href={pdfHref}
                download
                className="inline-flex items-center justify-center gap-1 px-4 py-2 rounded-lg bg-accent text-white font-medium hover:bg-accent-hover transition-colors"
                data-testid="count-report-download"
              >
                <Download className="w-4 h-4" />
                {t.report.download}
              </a>
            )}
          </div>
        </div>

        {completed && (
          <div className="rounded-lg bg-success-light text-success text-sm px-4 py-3">{tr.alreadyConfirmed}</div>
        )}
        {status === "cancelled" && (
          <div className="rounded-lg bg-gray-100 text-gray-600 text-sm px-4 py-3">{tr.cancelledNotice}</div>
        )}

        {/* Stats */}
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <Stat label={t.summary.matched} value={String(matchedN)} />
          <Stat label={t.summary.shortage} value={String(shortageN)} tone="danger" />
          <Stat label={t.summary.overage} value={String(overageN)} tone="success" />
          <Stat
            label={tr.netAdjustment}
            value={fill(tr.units, { n: signed(net) })}
            tone={net < 0 ? "danger" : net > 0 ? "success" : undefined}
          />
          <div className="bg-white rounded-2xl border border-border p-4 col-span-2 md:col-span-1">
            <p className="text-xs text-text-secondary">{tr.valueImpact}</p>
            {impact == null ? (
              <p className="text-sm text-text-secondary mt-1">{tr.valueImpactMissing}</p>
            ) : (
              <p className={`text-2xl font-bold mt-1 ${diffClass(impact)}`}>
                {impact > 0 ? "+" : ""}
                {formatCurrency(impact, locale)}
              </p>
            )}
            {!completed && impact != null && (
              <p className="text-[11px] text-text-secondary mt-1">{tr.valueImpactEstimate}</p>
            )}
          </div>
        </div>

        {/* Exceptions from a rejected confirm */}
        {invalidIds.length > 0 && (
          <div className="rounded-2xl border border-danger bg-danger-light/40 p-4 space-y-3">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-5 h-5 text-danger shrink-0" />
              <div>
                <p className="font-semibold text-danger">{tr.exceptionsTitle}</p>
                <p className="text-sm text-text-primary">{fill(tr.exceptionsBody, { n: invalidIds.length })}</p>
              </div>
            </div>
            <div className="bg-white rounded-lg border border-border divide-y divide-border">
              {invalidIds.map((pid) => {
                const line = q.data.lines.find((l) => l.productId === pid);
                return (
                  <div key={pid} className="p-3 flex items-center justify-between gap-3">
                    <span className="text-sm truncate" dir="auto">
                      {line?.productName ?? t.deletedProduct}
                      {line?.productSku ? ` · ${line.productSku}` : ""}
                    </span>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => void removeInvalid(pid)}
                      loading={removing === pid}
                      disabled={!!removing}
                    >
                      <Trash2 className="w-4 h-4 me-1" />
                      {t.counting.remove}
                    </Button>
                  </div>
                );
              })}
            </div>
          </div>
        )}
        {confirmError && (
          <div className="rounded-lg bg-danger-light text-danger text-sm px-4 py-3">{confirmError}</div>
        )}

        {/* Buckets */}
        <Tabs<Bucket>
          items={[
            { key: "shortage", label: tr.tab.shortage, badge: buckets.shortage.length },
            { key: "overage", label: tr.tab.overage, badge: buckets.overage.length },
            { key: "matched", label: tr.tab.matched, badge: buckets.matched.length },
            { key: "notCounted", label: tr.tab.notCounted, badge: buckets.notCounted.length },
          ]}
          active={bucket}
          onChange={setBucket}
          testIdPrefix="count-review-tab-"
        />

        {completed && report.isPending ? (
          <PageSkeleton rows={4} cards={false} />
        ) : rows.length === 0 ? (
          <div className="bg-white rounded-2xl border border-border py-12 text-center">
            <ClipboardText className="w-9 h-9 mx-auto mb-4 text-text-secondary" />
            <p className="text-text-secondary">{tr.emptyBucket}</p>
          </div>
        ) : (
          <div className="bg-white rounded-2xl border border-border overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 text-text-secondary">
                <tr>
                  <th className="text-start font-medium px-4 py-3">{tr.col.product}</th>
                  <th className="text-center font-medium px-4 py-3">{tr.col.system}</th>
                  <th className="text-center font-medium px-4 py-3">{tr.col.counted}</th>
                  <th className="text-center font-medium px-4 py-3">{tr.col.difference}</th>
                  <th className="text-end font-medium px-4 py-3">{tr.col.value}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {rows.map((r) => (
                  <tr key={r.key}>
                    <td className="px-4 py-3">
                      <p className="font-medium text-text-primary" dir="auto">{r.name ?? t.deletedProduct}</p>
                      {r.sku && <p className="text-xs text-text-secondary" dir="ltr">{r.sku}</p>}
                    </td>
                    <td className="px-4 py-3 text-center">{r.system}</td>
                    <td className="px-4 py-3 text-center">{r.counted ?? "—"}</td>
                    <td className={`px-4 py-3 text-center font-bold ${diffClass(r.diff)}`} dir="ltr">
                      {r.diff == null ? "—" : signed(r.diff)}
                    </td>
                    <td className={`px-4 py-3 text-end ${diffClass(r.value)}`}>
                      {r.value == null ? "—" : formatCurrency(r.value, locale)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

      </div>

      <ConfirmDialog
        isOpen={confirmOpen}
        onClose={() => !confirming && setConfirmOpen(false)}
        onConfirm={doConfirm}
        title={tr.confirmTitle}
        message={tr.confirmMessage}
        confirmText={tr.confirmCount}
        variant="primary"
        loading={confirming}
      />

      {toast && <Toast type={toast.type} message={toast.message} onClose={() => setToast(null)} />}
    </AppShell>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "danger" | "success" }) {
  const color = tone === "danger" ? "text-danger" : tone === "success" ? "text-success" : "text-text-primary";
  return (
    <div className="bg-white rounded-2xl border border-border p-4">
      <p className="text-xs text-text-secondary">{label}</p>
      <p className={`text-2xl font-bold mt-1 ${color}`} dir="auto">{value}</p>
    </div>
  );
}
