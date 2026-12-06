"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  EditableImportColumn,
  EditableImportPreviewBlock,
  EditableImportRow,
} from "@matgary/api-client/endpoints/ai";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { Check, Loader2 } from "@/lib/icons";
import { cn } from "@/lib/utils";
import { aiImportUpdateRow } from "@/lib/ai-chat/api";
import { cellToInput, fill, formatCell, importCellSpec, inputToCell, parseImportCell } from "@/lib/ai-chat/state";
import { numberErrorText } from "@/lib/forms/messages";
import { numberInputAttrs, sanitizeNumberField } from "@/lib/forms/number-field";
import { Card, Stat } from "./primitives";

type Cells = Record<string, string | number | null>;

/**
 * Editable import workspace (F11) — every row of the uploaded file with
 * inline-editable cells. Each edit is debounced per row and PATCHed to
 * /api/ai/import/update-row, which revalidates server-side and returns a
 * fresh block; we replace the snapshot so the UI mirrors the server.
 * Mirrors apps/mobile/src/components/ai/EditableImportPreviewBubble.tsx.
 */
export function EditableImportPreviewBubble({ block: initial }: { block: EditableImportPreviewBlock }) {
  const dict = useDictionary();
  const t = dict.app.aiChat.import.editable;
  // Server-authoritative snapshot, replaced after every successful PATCH.
  // (A new block from the agent remounts this via `key` in Block.tsx.)
  const [block, setBlock] = useState(initial);
  const sessionId = block.sessionId;

  const [saving, setSaving] = useState<Record<number, boolean>>({});
  const [saved, setSaved] = useState<Record<number, boolean>>({});
  const [errors, setErrors] = useState<Record<number, string | null>>({});
  const pending = useRef(new Map<number, Cells>());
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const flush = useCallback(
    async (rowIndex: number) => {
      const fields = pending.current.get(rowIndex);
      pending.current.delete(rowIndex);
      timers.current.delete(rowIndex);
      if (!fields) return;
      setSaving((s) => ({ ...s, [rowIndex]: true }));
      setErrors((s) => ({ ...s, [rowIndex]: null }));
      try {
        const res = await aiImportUpdateRow({ sessionId, rowIndex, fields });
        setBlock(res.block);
        setSaved((s) => ({ ...s, [rowIndex]: true }));
      } catch {
        // Server reasons are English diagnostics — show the localized copy.
        setErrors((s) => ({ ...s, [rowIndex]: t.saveFailed }));
      } finally {
        setSaving((s) => ({ ...s, [rowIndex]: false }));
      }
    },
    [sessionId, t.saveFailed],
  );

  const queueEdit = useCallback(
    (rowIndex: number, field: string, value: string | number | null) => {
      const prev = pending.current.get(rowIndex) ?? {};
      prev[field] = value;
      pending.current.set(rowIndex, prev);
      setSaved((s) => ({ ...s, [rowIndex]: false }));
      const existing = timers.current.get(rowIndex);
      if (existing) clearTimeout(existing);
      timers.current.set(rowIndex, setTimeout(() => void flush(rowIndex), 450));
    },
    [flush],
  );

  useEffect(() => {
    const map = timers.current;
    return () => {
      for (const id of map.values()) clearTimeout(id);
    };
  }, []);

  const issues = block.invalid + block.missing + block.ambiguous;
  const st = t.rowStatus;
  return (
    <Card>
      <div className="space-y-0.5">
        <h3 dir="auto" className="font-semibold">{block.title}</h3>
        {block.description ? <p dir="auto" className="text-sm text-text-secondary">{block.description}</p> : null}
        <p dir="auto" className="text-xs text-text-secondary">
          {block.fileName} · {fill(dict.app.aiChat.import.rows, { n: block.totalRows })}
        </p>
      </div>
      <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
        <Stat label={st.new} value={block.toCreate} tone="accent" />
        <Stat label={st.update} value={block.toUpdate} />
        <Stat label={st.skip} value={block.toSkip} tone="muted" />
        {block.invalid > 0 ? <Stat label={st.invalid} value={block.invalid} tone="danger" /> : null}
        {block.missing > 0 ? <Stat label={st.missing} value={block.missing} tone="warn" /> : null}
        {block.ambiguous > 0 ? <Stat label={st.ambiguous} value={block.ambiguous} tone="warn" /> : null}
      </div>
      <p className="text-xs text-text-secondary">{t.editHint}</p>
      <div className="overflow-auto max-h-[420px] rounded-lg border border-border">
        <table className="text-sm min-w-full">
          <thead className="bg-bg-main sticky top-0 z-10">
            <tr>
              <th className="px-3 py-2 text-start font-medium text-text-secondary whitespace-nowrap">#</th>
              {block.columns.map((c) => (
                <th
                  key={c.key}
                  className="px-3 py-2 text-start font-medium text-text-secondary whitespace-nowrap"
                  style={c.minWidth ? { minWidth: c.minWidth } : undefined}
                >
                  {c.label}
                  {c.required ? <span className="text-danger ms-0.5">*</span> : null}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row) => (
              <EditableRow
                key={row.rowId}
                row={row}
                columns={block.columns}
                currency={block.currency}
                saving={!!saving[row.rowIndex]}
                saved={!!saved[row.rowIndex]}
                error={errors[row.rowIndex] ?? null}
                onEdit={queueEdit}
              />
            ))}
          </tbody>
        </table>
      </div>
      <p className={cn("text-sm font-medium", block.readyToConfirm ? "text-success" : "text-orange-700")}>
        {block.readyToConfirm ? t.readyToConfirm : fill(t.fixIssuesFirst, { n: issues })}
      </p>
    </Card>
  );
}

function EditableRow({
  row,
  columns,
  currency,
  saving,
  saved,
  error,
  onEdit,
}: {
  row: EditableImportRow;
  columns: EditableImportColumn[];
  currency?: string;
  saving: boolean;
  saved: boolean;
  error: string | null;
  onEdit: (rowIndex: number, field: string, value: string | number | null) => void;
}) {
  const dict = useDictionary();
  const t = dict.app.aiChat.import.editable;
  const status = rowStatus(row, t.rowStatus);
  const rowErrors = [...row.errors, ...(row.issue ? [row.issue] : []), ...(error ? [error] : [])];
  return (
    <>
      <tr className="border-t border-border align-top">
        <td className="px-3 py-2 whitespace-nowrap">
          <div className="flex flex-col gap-1">
            <span className="text-xs text-text-secondary tabular-nums">{fill(t.rowLabel, { n: row.rowIndex })}</span>
            <span className={cn("text-[11px] font-medium rounded-full px-2 py-0.5 w-fit", status.cls)}>{status.label}</span>
            {saving ? (
              <span className="inline-flex items-center gap-1 text-[11px] text-text-secondary">
                <Loader2 className="w-3 h-3 animate-spin" />
                {t.saving}
              </span>
            ) : saved && !error ? (
              <span className="inline-flex items-center gap-1 text-[11px] text-success">
                <Check className="w-3 h-3" />
                {t.saved}
              </span>
            ) : null}
          </div>
        </td>
        {columns.map((c) => (
          <td key={c.key} className="px-2 py-1.5">
            <EditableCell
              col={c}
              value={row.cells[c.key] ?? null}
              existing={row.existing?.[c.key]}
              invalid={row.status === "invalid" || row.status === "missing"}
              currency={currency}
              onCommit={(v) => onEdit(row.rowIndex, c.key, v)}
            />
          </td>
        ))}
      </tr>
      {rowErrors.length > 0 ? (
        <tr>
          <td />
          <td colSpan={columns.length} className="px-3 pb-2 text-xs text-danger" dir="auto">
            {rowErrors.join(" · ")}
          </td>
        </tr>
      ) : null}
    </>
  );
}

function EditableCell({
  col,
  value,
  existing,
  invalid,
  currency,
  onCommit,
}: {
  col: EditableImportColumn;
  value: string | number | null;
  existing: string | number | null | undefined;
  invalid: boolean;
  currency?: string;
  onCommit: (v: string | number | null) => void;
}) {
  const dict = useDictionary();
  const locale = useLocale() === "ar" ? "ar" : "en";
  const t = dict.app.aiChat.import.editable;
  const [text, setText] = useState(() => cellToInput(value, col));
  const spec = importCellSpec(col);
  const parsed = parseImportCell(text, col);
  const cellError = parsed && !parsed.ok ? numberErrorText(parsed, dict, locale) : undefined;
  // Server snapshot changed (e.g. normalisation) → reflect it unless focused.
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(cellToInput(value, col));
  }, [value, col]);

  const changed =
    existing !== undefined && existing !== null && String(existing) !== String(value ?? "");
  const numeric = col.type === "number" || col.type === "money" || col.type === "integer";
  const base = cn(
    "w-full min-w-[96px] rounded-md border px-2 py-1 text-sm bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-accent",
    cellError || (invalid && col.required && (value === null || value === "")) ? "border-danger" : "border-border",
    numeric && "tabular-nums",
    !col.editable && "bg-bg-main text-text-secondary",
  );

  return (
    <div className="space-y-0.5">
      {col.type === "choice" && col.choices && col.editable ? (
        <select
          className={base}
          value={text}
          aria-label={col.label}
          onChange={(e) => {
            setText(e.target.value);
            const cell = inputToCell(e.target.value, col);
            if (cell !== undefined) onCommit(cell);
          }}
        >
          <option value="">—</option>
          {col.choices.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      ) : (
        <input
          className={base}
          value={text}
          readOnly={!col.editable}
          aria-label={col.label}
          {...(spec && col.editable
            ? { inputMode: numberInputAttrs(spec).inputMode, dir: "ltr" as const, autoComplete: "off" }
            : { dir: "auto" as const })}
          aria-invalid={cellError ? true : undefined}
          onFocus={() => (focused.current = true)}
          onBlur={() => (focused.current = false)}
          onChange={(e) => {
            const next = spec ? sanitizeNumberField(e.target.value, spec) : e.target.value;
            setText(next);
            const cell = inputToCell(next, col);
            // Invalid number → inline error, nothing sent (the server adapter
            // would floor / strip it otherwise).
            if (cell !== undefined) onCommit(cell);
          }}
        />
      )}
      {cellError ? (
        <p role="alert" className="text-[11px] text-danger whitespace-nowrap">
          {cellError}
        </p>
      ) : null}
      {changed ? (
        <p className="text-[11px] text-text-secondary whitespace-nowrap">
          {fill(t.wasLabel, { value: formatCell(existing, col.type === "money" ? "money" : numeric ? "number" : "text", currency, locale) })}
        </p>
      ) : null}
    </div>
  );
}

function rowStatus(
  row: EditableImportRow,
  t: { new: string; update: string; skip: string; invalid: string; missing: string; ambiguous: string; valid: string },
): { label: string; cls: string } {
  if (row.status === "invalid") return { label: t.invalid, cls: "bg-danger-light text-danger" };
  if (row.status === "missing") return { label: t.missing, cls: "bg-orange-100 text-orange-700" };
  if (row.status === "ambiguous") return { label: t.ambiguous, cls: "bg-orange-100 text-orange-700" };
  if (row.action === "create") return { label: t.new, cls: "bg-accent-light text-accent" };
  if (row.action === "update") return { label: t.update, cls: "bg-gray-100 text-gray-700" };
  if (row.action === "skip") return { label: t.skip, cls: "bg-gray-100 text-text-secondary" };
  return { label: t.valid, cls: "bg-success-light text-success" };
}
