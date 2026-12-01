"use client";

import type { ReactNode } from "react";
import type * as ai from "@matgary/api-client/endpoints/ai";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { AlertTriangle, Check, Info, Package, RotateCcw, TrendingDown, TrendingUp, XCircle } from "@/lib/icons";
import { cn } from "@/lib/utils";
import {
  fill,
  formatCell,
  formatMoney,
  formatNum,
  stateValue,
} from "@/lib/ai-chat/state";
import { ChartBubble } from "./ChartBubble";
import { ConfirmationBubble } from "./ConfirmationBubble";
import { EditableImportPreviewBubble } from "./EditableImportPreviewBubble";
import { Card, Stat } from "./primitives";

/**
 * Web dispatcher for every `AiBlock` the agent returns — the counterpart of
 * apps/mobile/src/components/ai/Block.tsx. The switch is exhaustive over the
 * shared union, so a new block kind breaks the build until it is rendered.
 */
export interface BlockProps {
  block: ai.AiBlock;
  conversationId?: string;
  /** Confirmation finished: new assistant blocks, or null (cancel / error). */
  onConfirmResult?: (blocks: ai.AiBlock[] | null) => void;
  /** Clarification option tapped → sent as a normal user turn. */
  onFollowUp?: (text: string) => void;
  /** Disables follow-up buttons while a turn is in flight. */
  busy?: boolean;
}

export function Block({ block, conversationId, onConfirmResult, onFollowUp, busy }: BlockProps) {
  switch (block.kind) {
    case "text":
      return <TextBubble block={block} />;
    case "chart":
      return <ChartBubble block={block} />;
    case "table":
      return <TableBubble block={block} />;
    case "kpi":
      return <KpiBubble block={block} />;
    case "product_card":
      return <ProductCardBubble block={block} />;
    case "confirmation":
      return (
        <ConfirmationBubble
          block={block}
          conversationId={conversationId}
          onResult={(b) => onConfirmResult?.(b)}
        />
      );
    case "clarification":
      return <ClarificationBubble block={block} onFollowUp={onFollowUp} busy={busy} />;
    case "comparison":
      return <ComparisonBubble block={block} />;
    case "inventory_summary":
      return <InventorySummaryBubble block={block} />;
    case "sales_summary":
      return <SalesSummaryBubble block={block} />;
    case "warning":
      return <WarningBubble block={block} />;
    case "knowledge_answer":
      return <KnowledgeAnswerBubble block={block} />;
    case "rollback_preview":
      return <RollbackPreviewBubble block={block} />;
    case "rollback_result":
      return <RollbackResultBubble block={block} />;
    case "rollback_conflict":
      return <NoticeCard tone="danger" title={block.title} message={block.message} detail={block.reason} />;
    case "import_preview":
      return <ImportPreviewBubble block={block} />;
    case "editable_import_preview":
      return <EditableImportPreviewBubble key={`${block.sessionId}:${block.computedAt}`} block={block} />;
    case "import_question":
      return <ImportQuestionBubble block={block} />;
    case "import_result":
      return <ImportResultBubble block={block} />;
    case "import_conflict":
      return <ImportConflictBubble block={block} />;
    case "bulk_preview":
      return <BulkPreviewBubble block={block} />;
    case "bulk_result":
      return <BulkResultBubble block={block} />;
  }
}

/* ───────────────────────────── shared bits ───────────────────────────── */

function useT() {
  return useDictionary().app.aiChat;
}

function useUiLocale(): "ar" | "en" {
  return useLocale() === "ar" ? "ar" : "en";
}

function CardTitle({ title, description }: { title?: string; description?: string }) {
  if (!title && !description) return null;
  return (
    <div className="space-y-0.5">
      {title ? <h3 dir="auto" className="font-semibold text-text-primary">{title}</h3> : null}
      {description ? <p dir="auto" className="text-sm text-text-secondary">{description}</p> : null}
    </div>
  );
}

function StatGrid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">{children}</div>;
}

function TrendPill({ pct }: { pct: number | null | undefined }) {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return null;
  const up = pct >= 0;
  const Icon = up ? TrendingUp : TrendingDown;
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs font-medium tabular-nums", up ? "text-success" : "text-danger")}>
      <Icon className="w-3.5 h-3.5" />
      <span dir="ltr">{`${up ? "+" : ""}${formatNum(pct)}%`}</span>
    </span>
  );
}

function NoticeCard({
  tone,
  title,
  message,
  detail,
  children,
}: {
  tone: "info" | "warning" | "danger";
  title: string;
  message?: string;
  detail?: string;
  children?: ReactNode;
}) {
  const styles = {
    info: "border-border",
    warning: "border-orange-200 bg-orange-50",
    danger: "border-danger/20 bg-danger-light",
  }[tone];
  const Icon = tone === "info" ? Info : tone === "warning" ? AlertTriangle : XCircle;
  const iconTone = tone === "info" ? "text-accent" : tone === "warning" ? "text-orange-700" : "text-danger";
  return (
    <div className={cn("rounded-xl border p-4 space-y-2 bg-white", styles)}>
      <div className="flex items-start gap-2">
        <Icon className={cn("w-5 h-5 shrink-0 mt-0.5", iconTone)} />
        <div className="min-w-0 space-y-1">
          <p dir="auto" className="font-semibold text-text-primary">{title}</p>
          {message ? <p dir="auto" className="text-sm text-text-primary whitespace-pre-wrap">{message}</p> : null}
          {detail ? <p dir="auto" className="text-xs text-text-secondary">{detail}</p> : null}
        </div>
      </div>
      {children}
    </div>
  );
}

/* ───────────────────────────── renderers ─────────────────────────────── */

function TextBubble({ block }: { block: ai.TextBlock }) {
  return (
    <div className="flex justify-start">
      <div
        dir="auto"
        className="max-w-[92%] bg-white border border-border rounded-2xl rounded-es-sm px-4 py-2.5 text-[15px] leading-relaxed text-text-primary whitespace-pre-wrap break-words"
      >
        {block.text}
      </div>
    </div>
  );
}

function TableBubble({ block }: { block: ai.TableBlock }) {
  const locale = useUiLocale();
  const alignClass = (a: ai.TableColumn["align"], f: ai.TableColumn["format"]) =>
    a === "center" ? "text-center" : a === "end" || (!a && (f === "money" || f === "number" || f === "percent")) ? "text-end" : "text-start";
  return (
    <Card className="p-0 space-y-0 overflow-hidden">
      <div className="p-4 pb-2">
        <CardTitle title={block.title} description={block.description} />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-bg-main">
            <tr>
              {block.columns.map((c) => (
                <th key={c.key} className={cn("px-4 py-2 font-medium text-text-secondary whitespace-nowrap", alignClass(c.align, c.format))}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row, i) => (
              <tr key={i} className="border-t border-border">
                {block.columns.map((c) => (
                  <td
                    key={c.key}
                    dir="auto"
                    className={cn(
                      "px-4 py-2 whitespace-nowrap",
                      c.format && c.format !== "text" && "tabular-nums",
                      alignClass(c.align, c.format),
                    )}
                  >
                    {formatCell(row[c.key], c.format, block.currency, locale)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function KpiBubble({ block }: { block: ai.KpiBlock }) {
  return (
    <Card>
      <CardTitle title={block.title} />
      <div className="grid grid-cols-2 lg:grid-cols-3 gap-2">
        {block.items.map((it, i) => (
          <div key={i} className="rounded-lg border border-border px-3 py-2 min-w-0">
            <p dir="auto" className="text-xs text-text-secondary truncate">{it.label}</p>
            <p dir="auto" className="text-lg font-bold tabular-nums whitespace-nowrap">{it.value}</p>
            <TrendPill pct={it.trendPct} />
          </div>
        ))}
      </div>
    </Card>
  );
}

function ProductCardBubble({ block }: { block: ai.ProductCardBlock }) {
  const t = useT().productCard;
  const locale = useUiLocale();
  const stock =
    block.stockState === "out_of_stock"
      ? { text: t.outOfStock, cls: "bg-danger-light text-danger" }
      : block.stockState === "low_stock"
        ? { text: fill(t.lowStock, { n: block.quantity }), cls: "bg-orange-100 text-orange-700" }
        : { text: fill(t.inStock, { n: block.quantity }), cls: "bg-success-light text-success" };
  return (
    <Card className="flex gap-3 space-y-0 items-start">
      {block.imageUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- remote catalog image, arbitrary host
        <img src={block.imageUrl} alt="" className="w-16 h-16 rounded-lg object-cover border border-border shrink-0" />
      ) : (
        <div className="w-16 h-16 rounded-lg border border-border flex items-center justify-center shrink-0">
          <Package className="w-6 h-6 text-text-secondary" />
        </div>
      )}
      <div className="min-w-0 flex-1 space-y-1">
        <p dir="auto" className="font-semibold truncate">{block.name}</p>
        {block.brand ? <p dir="auto" className="text-xs text-text-secondary truncate">{block.brand}</p> : null}
        <p className="font-bold tabular-nums">{formatMoney(block.price, block.currency, locale)}</p>
        <div className="flex flex-wrap items-center gap-2">
          <span className={cn("text-xs font-medium rounded-full px-2 py-0.5", stock.cls)}>{stock.text}</span>
          {block.sku ? <span className="text-xs text-text-secondary">{fill(t.sku, { sku: block.sku })}</span> : null}
        </div>
        {block.caption ? <p dir="auto" className="text-sm text-text-secondary">{block.caption}</p> : null}
      </div>
    </Card>
  );
}

function ClarificationBubble({
  block,
  onFollowUp,
  busy,
}: {
  block: ai.ClarificationBlock;
  onFollowUp?: (text: string) => void;
  busy?: boolean;
}) {
  const t = useT().clarification;
  return (
    <Card>
      <CardTitle title={block.title} description={block.prompt ?? t.pickOne} />
      <div className="flex flex-col gap-2">
        {block.options.map((o) => (
          <button
            key={o.entityId}
            type="button"
            disabled={busy || !onFollowUp}
            onClick={() => onFollowUp?.(o.followUpText)}
            className="text-start rounded-lg border border-border px-3 py-2 hover:border-accent hover:bg-accent-light transition-colors disabled:opacity-50 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <span dir="auto" className="block font-medium">{o.label}</span>
            {o.hint ? <span dir="auto" className="block text-xs text-text-secondary">{o.hint}</span> : null}
          </button>
        ))}
      </div>
    </Card>
  );
}

function ComparisonBubble({ block }: { block: ai.ComparisonBlock }) {
  const t = useT().comparison;
  const locale = useUiLocale();
  return (
    <Card className="p-0 space-y-0 overflow-hidden">
      <div className="p-4 pb-2">
        <CardTitle title={block.title} description={block.description} />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-bg-main">
            <tr>
              <th className="px-4 py-2" />
              {block.entities.map((e) => (
                <th key={e.entityId} className="px-4 py-2 text-start font-medium whitespace-nowrap">
                  <span dir="auto" className="block">{e.label}</span>
                  {e.subtitle ? <span dir="auto" className="block text-xs font-normal text-text-secondary">{e.subtitle}</span> : null}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.attributes.map((a) => (
              <tr key={a.label} className="border-t border-border">
                <td dir="auto" className="px-4 py-2 text-text-secondary whitespace-nowrap">{a.label}</td>
                {block.entities.map((e) => {
                  // Keyed attribute.label → entityId (lib/ai/responses.ts).
                  const v = block.values[a.label]?.[e.entityId];
                  const win = a.winnerEntityId === e.entityId;
                  return (
                    <td key={e.entityId} className={cn("px-4 py-2 whitespace-nowrap tabular-nums", win && "font-semibold text-accent")}>
                      <span dir="auto">{v === null || v === undefined || v === "" ? t.unavailable : formatCell(v, a.format, block.currency, locale)}</span>
                      {win ? <span className="ms-2 text-xs font-medium">{t.winner}</span> : null}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function InventorySummaryBubble({ block }: { block: ai.InventorySummaryBlock }) {
  const t = useT().inventorySummary;
  const locale = useUiLocale();
  return (
    <Card>
      <CardTitle title={block.title} description={block.scope} />
      <StatGrid>
        <Stat label={t.total} value={block.totalProducts} />
        <Stat label={t.lowStock} value={block.lowStockCount} tone={block.lowStockCount > 0 ? "warn" : "muted"} />
        <Stat label={t.outOfStock} value={block.outOfStockCount} tone={block.outOfStockCount > 0 ? "danger" : "muted"} />
        {block.stockValue !== undefined ? (
          <Stat
            label={block.stockValueBasis === "cost" ? t.stockValueCost : t.stockValueRetail}
            value={formatMoney(block.stockValue, block.currency, locale)}
          />
        ) : null}
      </StatGrid>
      {block.highlights && block.highlights.length > 0 ? (
        <div className="space-y-1">
          <p className="text-xs font-medium text-text-secondary">{t.urgent}</p>
          <ul className="divide-y divide-border">
            {block.highlights.map((h) => (
              <li key={h.productId} className="flex items-center justify-between gap-2 py-1.5 text-sm">
                <span dir="auto" className="truncate">{h.name}</span>
                <span className={cn("tabular-nums font-medium", h.state === "out_of_stock" ? "text-danger" : "text-orange-700")}>
                  {formatNum(h.quantity)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Card>
  );
}

function SalesSummaryBubble({ block }: { block: ai.SalesSummaryBlock }) {
  const t = useT().salesSummary;
  const locale = useUiLocale();
  const hasTrend = block.revenueTrendPct != null || block.ordersTrendPct != null;
  return (
    <Card>
      <CardTitle title={block.title} description={[block.periodLabel, block.scope].filter(Boolean).join(" · ")} />
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <div className="rounded-lg border border-border px-3 py-2">
          <p className="text-xs text-text-secondary">{t.revenue}</p>
          <p className="text-lg font-bold tabular-nums whitespace-nowrap">{formatMoney(block.revenue, block.currency, locale)}</p>
          <TrendPill pct={block.revenueTrendPct} />
        </div>
        <div className="rounded-lg border border-border px-3 py-2">
          <p className="text-xs text-text-secondary">{t.orders}</p>
          <p className="text-lg font-bold tabular-nums">{formatNum(block.orders)}</p>
          <TrendPill pct={block.ordersTrendPct} />
        </div>
        <div className="rounded-lg border border-border px-3 py-2">
          <p className="text-xs text-text-secondary">{t.averageOrderValue}</p>
          <p className="text-lg font-bold tabular-nums whitespace-nowrap">{formatMoney(block.averageOrderValue, block.currency, locale)}</p>
        </div>
      </div>
      <p className="text-xs text-text-secondary">{hasTrend ? t.vsPrevious : t.noTrend}</p>
      {block.topLine ? (
        <div className="flex items-center justify-between gap-2 text-sm border-t border-border pt-2">
          <span dir="auto" className="text-text-secondary">{block.topLine.label}</span>
          <span dir="auto" className="font-medium">{block.topLine.value}</span>
        </div>
      ) : null}
    </Card>
  );
}

function WarningBubble({ block }: { block: ai.WarningBlock }) {
  const t = useT().warning;
  const tone = block.severity === "error" ? "danger" : block.severity === "warning" ? "warning" : "info";
  return <NoticeCard tone={tone} title={block.title || t[block.severity]} message={block.message} />;
}

function KnowledgeAnswerBubble({ block }: { block: ai.KnowledgeAnswerBlock }) {
  const t = useT().knowledge;
  return (
    <Card>
      <p dir="auto" className="text-[15px] leading-relaxed whitespace-pre-wrap">{block.answer}</p>
      {block.sources.length > 0 ? (
        <div className="space-y-1 border-t border-border pt-2">
          <p className="text-xs font-medium text-text-secondary">{t.sources}</p>
          <ul className="space-y-1">
            {block.sources.map((s) => (
              <li key={s.chunkId} className="flex items-center justify-between gap-2 text-sm">
                <span className="min-w-0">
                  <span dir="auto" className="block truncate">{s.title}</span>
                  {s.section ? <span dir="auto" className="block text-xs text-text-secondary truncate">{fill(t.section, { name: s.section })}</span> : null}
                </span>
                <span
                  className={cn(
                    "text-[11px] font-medium rounded-full px-2 py-0.5 shrink-0",
                    s.tier === "HIGH" ? "bg-success-light text-success" : s.tier === "MEDIUM" ? "bg-orange-100 text-orange-700" : "bg-gray-100 text-gray-700",
                  )}
                >
                  {s.tier}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Card>
  );
}

function StateDiff({
  fields,
  columns,
}: {
  fields: string[];
  columns: { label: string; state: Record<string, unknown>; strong?: boolean }[];
}) {
  const t = useT().rollback;
  if (fields.length === 0) return null;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-text-secondary">
            <th className="text-start font-medium py-1 pe-3">{t.field}</th>
            {columns.map((c) => (
              <th key={c.label} className="text-start font-medium py-1 pe-3">{c.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {fields.map((f) => (
            <tr key={f} className="border-t border-border">
              <td className="py-1.5 pe-3 text-text-secondary whitespace-nowrap">{f}</td>
              {columns.map((c) => (
                <td key={c.label} dir="auto" className={cn("py-1.5 pe-3 tabular-nums", c.strong && "font-semibold")}>
                  {stateValue(c.state[f])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function RollbackPreviewBubble({ block }: { block: ai.RollbackPreviewBlock }) {
  const t = useT().rollback;
  return (
    <Card>
      <div className="flex items-start gap-2">
        <RotateCcw className="w-5 h-5 text-accent shrink-0 mt-0.5" />
        <CardTitle title={block.title} description={block.description} />
      </div>
      <p dir="auto" className="text-sm font-medium">{block.entityLabel}</p>
      <StateDiff
        fields={block.affectedFields}
        columns={[
          { label: t.current, state: block.currentState },
          { label: t.before, state: block.beforeState, strong: true },
        ]}
      />
      {block.destructive ? <p className="text-xs text-danger">{t.destructive}</p> : null}
    </Card>
  );
}

function RollbackResultBubble({ block }: { block: ai.RollbackResultBlock }) {
  const t = useT().rollback;
  return (
    <Card>
      <div className="flex items-start gap-2">
        <Check className="w-5 h-5 text-success shrink-0 mt-0.5" />
        <CardTitle title={block.title} description={block.message} />
      </div>
      <p dir="auto" className="text-sm font-medium">{block.entityLabel}</p>
      <StateDiff
        fields={block.affectedFields}
        columns={[
          { label: t.after, state: block.afterState },
          { label: t.restored, state: block.restoredState, strong: true },
        ]}
      />
    </Card>
  );
}

function ImportPreviewBubble({ block }: { block: ai.ImportPreviewBlock }) {
  const s = useT().stats;
  const t = useT().import;
  return (
    <Card>
      <CardTitle title={block.title} description={block.description} />
      <p dir="auto" className="text-xs text-text-secondary">
        {block.fileName} · {fill(t.rows, { n: block.totalRows })}
      </p>
      <StatGrid>
        <Stat label={s.new} value={block.toCreate} tone="accent" />
        <Stat label={s.update} value={block.toUpdate} />
        <Stat label={s.skip} value={block.toSkip} tone="muted" />
        {block.invalid > 0 ? <Stat label={s.invalid} value={block.invalid} tone="danger" /> : null}
        {block.missing > 0 ? <Stat label={s.missing} value={block.missing} tone="warn" /> : null}
        {block.ambiguous > 0 ? <Stat label={s.ambiguous} value={block.ambiguous} tone="warn" /> : null}
      </StatGrid>
      {block.sampleIssues.length > 0 ? (
        <ul className="text-sm space-y-1">
          {block.sampleIssues.map((i) => (
            <li key={`${i.rowIndex}-${i.status}`} className="flex gap-2">
              <span className="text-text-secondary tabular-nums shrink-0">#{i.rowIndex}</span>
              <span dir="auto" className="text-danger">{i.issue}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}

function ImportQuestionBubble({ block }: { block: ai.ImportQuestionBlock }) {
  const t = useT().import;
  return (
    <NoticeCard tone="info" title={block.title || t.questionsTitle}>
      <ul className="space-y-2 ps-7">
        {block.questions.map((q, i) => (
          <li key={i} className="text-sm">
            <p dir="auto">{q.message}</p>
            {q.affectedRows.length > 0 ? (
              <p className="text-xs text-text-secondary tabular-nums">
                {fill(t.affectedRows, { rows: q.affectedRows.slice(0, 12).join(", ") + (q.affectedRows.length > 12 ? "…" : "") })}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </NoticeCard>
  );
}

function ImportResultBubble({ block }: { block: ai.ImportResultBlock }) {
  const s = useT().stats;
  return (
    <Card>
      <CardTitle title={block.title} description={block.message} />
      <StatGrid>
        <Stat label={s.created} value={block.created} tone="success" />
        <Stat label={s.updated} value={block.updated} />
        <Stat label={s.skipped} value={block.skipped} tone="muted" />
        <Stat label={s.failed} value={block.failed} tone={block.failed > 0 ? "danger" : "muted"} />
      </StatGrid>
      {block.failures.length > 0 ? (
        <ul className="text-sm space-y-1">
          {block.failures.slice(0, 10).map((f) => (
            <li key={f.rowIndex} className="flex gap-2">
              <span className="text-text-secondary tabular-nums shrink-0">#{f.rowIndex}</span>
              <span dir="auto" className="text-danger">{f.reason}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}

function ImportConflictBubble({ block }: { block: ai.ImportConflictBlock }) {
  const s = useT().stats;
  return (
    <NoticeCard tone="warning" title={block.title} message={block.message}>
      <div className="grid grid-cols-3 gap-2">
        <Stat label={s.reversed} value={block.reversed} />
        <Stat label={s.conflicted} value={block.conflicted} tone={block.conflicted > 0 ? "warn" : "muted"} />
        <Stat label={s.failed} value={block.failed} tone={block.failed > 0 ? "danger" : "muted"} />
      </div>
    </NoticeCard>
  );
}

function BulkPreviewBubble({ block }: { block: ai.BulkPreviewBlock }) {
  const s = useT().stats;
  const locale = useUiLocale();
  return (
    <Card>
      <CardTitle title={block.title} description={block.description} />
      <StatGrid>
        <Stat label={s.eligible} value={block.totalEligible} tone="accent" />
        <Stat label={s.matched} value={block.totalMatched} />
        {block.skippedOverCap > 0 ? <Stat label={s.overCap} value={block.skippedOverCap} tone="warn" /> : null}
        <Stat
          label={s.netChange}
          value={formatMoney(block.totalPriceDelta, undefined, locale)}
          tone={block.totalPriceDelta >= 0 ? "success" : "danger"}
        />
      </StatGrid>
      {block.sampleChanges.length > 0 ? (
        <ul className="divide-y divide-border text-sm">
          {block.sampleChanges.map((c) => (
            <li key={c.productId} className="flex items-center justify-between gap-2 py-1.5">
              <span dir="auto" className="truncate">{c.name}</span>
              <span className="tabular-nums whitespace-nowrap">
                <span className="text-text-secondary line-through">{formatMoney(c.beforePrice, undefined, locale)}</span>
                <span className="mx-1.5 text-text-secondary" aria-hidden>
                  {locale === "ar" ? "←" : "→"}
                </span>
                <span className="font-semibold">{formatMoney(c.afterPrice, undefined, locale)}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}

function BulkResultBubble({ block }: { block: ai.BulkResultBlock }) {
  const s = useT().stats;
  return (
    <Card>
      <CardTitle title={block.title} description={block.message} />
      <div className="grid grid-cols-3 gap-2">
        <Stat label={s.updated} value={block.updated} tone="success" />
        <Stat label={s.skipped} value={block.skipped} tone={block.skipped > 0 ? "warn" : "muted"} />
        <Stat label={s.failed} value={block.failed} tone={block.failed > 0 ? "danger" : "muted"} />
      </div>
      {block.reasons.length > 0 ? (
        <ul className="text-sm space-y-1">
          {block.reasons.slice(0, 10).map((r) => (
            <li key={`${r.productId}-${r.code}`} dir="auto" className="text-danger">{r.message}</li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}
