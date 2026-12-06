"use client";

import { useEffect, useMemo, useState } from "react";
import { Printer } from "@/lib/icons";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { Receipt } from "./Receipt";
import { InvoiceReceipt } from "./InvoiceReceipt";
import type { ReceiptSaleData, ReceiptInvoiceData } from "./SaleForm";
import { useDictionary } from "@/components/i18n/DictionaryProvider";
import { NumberInput } from "@/components/ui/NumberInput";
import { numberFieldValue, type NumberFieldSpec } from "@/lib/forms/number-field";

// Local print options (never sent to the server). Whole millimetres/copies;
// an out-of-range value is an inline error and blocks printing instead of
// being silently clamped (custom width was never clamped at all).
export const PRINT_WIDTH_SPEC: NumberFieldSpec = { kind: "integer", min: 20, max: 420 };
/** Empty or 0 = auto height. */
export const PRINT_HEIGHT_SPEC: NumberFieldSpec = { kind: "integer", min: 0, max: 1000, optional: true };
export const PRINT_COPIES_SPEC: NumberFieldSpec = { kind: "integer", min: 1, max: 10 };

type PaperPreset = "auto_one" | "xp330b_80" | "thermal_58" | "a4" | "letter" | "custom";
type Orientation = "portrait" | "landscape";
type MarginPreset = "none" | "narrow" | "normal";

interface PrintOptions {
  paper: PaperPreset;
  widthMm: number;
  heightMm: number | "auto";
  orientation: Orientation;
  margin: MarginPreset;
  scale: number;
  copies: number;
  pagesPerSheet: 1 | 2 | 4;
  fitToPage: boolean;
}

const PAPER_SPECS: Record<
  PaperPreset,
  { widthMm: number; heightMm: number | "auto"; thermal: boolean; useDriverPaper: boolean }
> = {
  auto_one: { widthMm: 80, heightMm: "auto", thermal: false, useDriverPaper: true },
  xp330b_80: { widthMm: 80, heightMm: "auto", thermal: true, useDriverPaper: false },
  thermal_58: { widthMm: 58, heightMm: "auto", thermal: true, useDriverPaper: false },
  a4: { widthMm: 210, heightMm: 297, thermal: false, useDriverPaper: false },
  letter: { widthMm: 216, heightMm: 279, thermal: false, useDriverPaper: false },
  custom: { widthMm: 80, heightMm: "auto", thermal: true, useDriverPaper: false },
};

const MARGIN_MM: Record<MarginPreset, number> = {
  none: 0,
  narrow: 3,
  normal: 10,
};

const DEFAULT_OPTS: PrintOptions = {
  paper: "auto_one",
  widthMm: 80,
  heightMm: "auto",
  orientation: "portrait",
  margin: "none",
  scale: 100,
  copies: 1,
  pagesPerSheet: 1,
  fitToPage: true,
};

interface PrintOptionsModalProps {
  isOpen: boolean;
  onClose: () => void;
  receiptData: ReceiptSaleData | null;
  invoiceData?: ReceiptInvoiceData | null;
  onConfirm: () => void;
}

function buildPrintStyle(
  opts: PrintOptions,
  preset: typeof PAPER_SPECS[PaperPreset],
): string {
  const { widthMm, heightMm, orientation, margin, scale, pagesPerSheet, fitToPage } = opts;
  const mm = MARGIN_MM[margin];
  const contentWidth = Math.max(widthMm - mm * 2, 20);

  // Three modes:
  // 1. useDriverPaper (auto_one): no @page size — printer uses its own paper
  //    (A4/Letter/whatever the user picks in the browser dialog). One receipt
  //    centered per sheet. This is the only mode that *guarantees* no 4-up tiling.
  // 2. thermal: @page is locked to the roll width so the printer cuts correctly.
  // 3. fixed paper (A4/Letter/custom): @page matches the chosen size.
  let pageRule: string;
  if (preset.useDriverPaper) {
    pageRule = `@page { margin: ${mm}mm; }`;
  } else if (preset.thermal) {
    pageRule = `@page { size: ${widthMm}mm ${heightMm === "auto" ? "auto" : `${heightMm}mm`} ${orientation}; margin: ${mm}mm; }`;
  } else {
    const sizePart = heightMm === "auto" ? `${widthMm}mm auto` : `${widthMm}mm ${heightMm}mm`;
    pageRule = `@page { size: ${sizePart} ${orientation}; margin: ${mm}mm; }`;
  }

  const gridCols = pagesPerSheet >= 2 ? 2 : 1;
  const gridRows = pagesPerSheet === 4 ? 2 : 1;

  // fitToPage stretches the receipt vertically to fill the page so there is no
  // blank space between the bottom of the receipt and the bottom of the paper.
  const fitRules = fitToPage && pagesPerSheet === 1
    ? `
      .print-receipt-container > * {
        min-height: 100vh;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
      }
    `
    : "";

  return `
    @media print {
      html, body { background: #fff !important; }
      ${pageRule}
      .print-receipt-container {
        display: ${pagesPerSheet > 1 ? "grid" : "block"} !important;
        ${pagesPerSheet > 1 ? `grid-template-columns: repeat(${gridCols}, 1fr); grid-template-rows: repeat(${gridRows}, auto); gap: 4mm;` : ""}
        width: ${contentWidth}mm !important;
        margin: 0 auto !important;
        transform: scale(${scale / 100});
        transform-origin: top center;
      }
      .receipt {
        width: 100% !important;
        page-break-after: always;
        break-after: page;
      }
      .receipt:last-child {
        page-break-after: auto;
        break-after: auto;
      }
      ${fitRules}
    }
  `;
}

export function PrintOptionsModal({ isOpen, onClose, receiptData, invoiceData, onConfirm }: PrintOptionsModalProps) {
  const dict = useDictionary();
  const t = dict.app.sales.print;
  const useInvoice = !!invoiceData;
  const [opts, setOpts] = useState<PrintOptions>(DEFAULT_OPTS);
  const [widthRaw, setWidthRaw] = useState(String(DEFAULT_OPTS.widthMm));
  const [heightRaw, setHeightRaw] = useState("");
  const [copiesRaw, setCopiesRaw] = useState(String(DEFAULT_OPTS.copies));

  const selectedPaper = PAPER_SPECS[opts.paper];
  const widthOk = opts.paper !== "custom" || numberFieldValue(widthRaw, PRINT_WIDTH_SPEC) !== undefined;
  const heightOk = opts.paper !== "custom" || numberFieldValue(heightRaw, PRINT_HEIGHT_SPEC) !== undefined;
  const copiesOk = numberFieldValue(copiesRaw, PRINT_COPIES_SPEC) !== undefined;
  const optionsValid = widthOk && heightOk && copiesOk;

  useEffect(() => {
    if (isOpen) {
      setOpts(DEFAULT_OPTS);
      setWidthRaw(String(DEFAULT_OPTS.widthMm));
      setHeightRaw("");
      setCopiesRaw(String(DEFAULT_OPTS.copies));
    }
  }, [isOpen]);

  const handlePaperChange = (paper: PaperPreset) => {
    const preset = PAPER_SPECS[paper];
    setWidthRaw(String(preset.widthMm));
    setHeightRaw(preset.heightMm === "auto" ? "" : String(preset.heightMm));
    setOpts((o) => ({
      ...o,
      paper,
      widthMm: preset.widthMm,
      heightMm: preset.heightMm,
      orientation: preset.thermal || preset.useDriverPaper ? "portrait" : o.orientation,
      margin: preset.thermal || preset.useDriverPaper ? "none" : "normal",
      pagesPerSheet: preset.thermal || preset.useDriverPaper ? 1 : o.pagesPerSheet,
    }));
  };

  const renderCopiesCount = useMemo(
    () => Array.from({ length: opts.copies }, (_, i) => i),
    [opts.copies]
  );

  const handlePrint = () => {
    if (!receiptData && !invoiceData) return;
    if (!optionsValid) return;
    const existing = document.getElementById("print-options-dynamic");
    if (existing) existing.remove();

    const style = document.createElement("style");
    style.id = "print-options-dynamic";
    style.textContent = buildPrintStyle(opts, selectedPaper);
    document.head.appendChild(style);

    const cleanup = () => {
      const el = document.getElementById("print-options-dynamic");
      if (el) el.remove();
      window.removeEventListener("afterprint", cleanup);
    };
    window.addEventListener("afterprint", cleanup);

    requestAnimationFrame(() => {
      window.print();
      onConfirm();
    });
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={t.title} className="max-w-3xl">
      <div className="grid lg:grid-cols-2 gap-4 sm:gap-6">
        {/* Options Column */}
        <div className="space-y-4 order-2 lg:order-1">
          <div>
            <label className="block text-sm font-medium mb-2">{t.paperLabel}</label>
            <div className="grid grid-cols-1 gap-2">
              {(Object.keys(PAPER_SPECS) as PaperPreset[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => handlePaperChange(key)}
                  className={`text-start px-3 py-2 rounded-lg border text-sm transition-colors ${
                    opts.paper === key
                      ? "bg-accent text-white border-accent"
                      : "bg-white border-border hover:bg-accent-light"
                  }`}
                >
                  {t.paper[key]}
                </button>
              ))}
            </div>
          </div>

          {opts.paper === "custom" && (
            <div className="grid grid-cols-2 gap-3">
              <NumberInput
                id="print-width"
                label={t.customWidth}
                spec={PRINT_WIDTH_SPEC}
                value={widthRaw}
                showError
                onValueChange={(raw) => {
                  setWidthRaw(raw);
                  const v = numberFieldValue(raw, PRINT_WIDTH_SPEC);
                  if (typeof v === "number") setOpts((o) => ({ ...o, widthMm: v }));
                }}
              />
              <NumberInput
                id="print-height"
                label={t.customHeight}
                spec={PRINT_HEIGHT_SPEC}
                value={heightRaw}
                placeholder="0"
                showError
                onValueChange={(raw) => {
                  setHeightRaw(raw);
                  const v = numberFieldValue(raw, PRINT_HEIGHT_SPEC);
                  if (v !== undefined) setOpts((o) => ({ ...o, heightMm: v && v > 0 ? v : "auto" }));
                }}
              />
            </div>
          )}

          <div>
            <label className="block text-sm font-medium mb-2">{t.orientationLabel}</label>
            <div className="flex rounded-lg overflow-hidden border border-border">
              {(["portrait", "landscape"] as Orientation[]).map((o) => (
                <button
                  key={o}
                  type="button"
                  disabled={selectedPaper.thermal}
                  onClick={() => setOpts((prev) => ({ ...prev, orientation: o }))}
                  className={`flex-1 py-2 text-sm font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                    opts.orientation === o ? "bg-accent text-white" : "bg-white text-text-secondary"
                  }`}
                >
                  {t.orientation[o]}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium mb-2">{t.marginsLabel}</label>
            <div className="flex rounded-lg overflow-hidden border border-border">
              {(["none", "narrow", "normal"] as MarginPreset[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setOpts((o) => ({ ...o, margin: m }))}
                  className={`flex-1 py-2 text-xs font-medium transition-colors ${
                    opts.margin === m ? "bg-accent text-white" : "bg-white text-text-secondary"
                  }`}
                >
                  {t.margins[m]}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium mb-2">
              {t.scaleLabel.replace("{pct}", String(opts.scale))}
            </label>
            <input
              type="range"
              min={50}
              max={150}
              step={5}
              value={opts.scale}
              onChange={(e) => setOpts((o) => ({ ...o, scale: Number(e.target.value) }))}
              className="w-full"
            />
          </div>

          <NumberInput
            id="print-copies"
            label={t.copies}
            spec={PRINT_COPIES_SPEC}
            value={copiesRaw}
            showError
            onValueChange={(raw) => {
              setCopiesRaw(raw);
              const v = numberFieldValue(raw, PRINT_COPIES_SPEC);
              if (typeof v === "number") setOpts((o) => ({ ...o, copies: v }));
            }}
          />

          {!selectedPaper.thermal && !selectedPaper.useDriverPaper && (
            <div>
              <label className="block text-sm font-medium mb-2">{t.pagesPerSheetLabel}</label>
              <div className="flex rounded-lg overflow-hidden border border-border">
                {([1, 2, 4] as const).map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setOpts((o) => ({ ...o, pagesPerSheet: n }))}
                    className={`flex-1 py-2 text-sm font-medium transition-colors ${
                      opts.pagesPerSheet === n ? "bg-accent text-white" : "bg-white text-text-secondary"
                    }`}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>
          )}

          {opts.pagesPerSheet === 1 && (
            <label className="flex items-center justify-between gap-3 p-3 rounded-lg border border-border bg-white cursor-pointer">
              <div>
                <p className="text-sm font-medium">{t.fitToPageLabel}</p>
                <p className="text-xs text-text-secondary mt-0.5">
                  {t.fitToPageHint}
                </p>
              </div>
              <input
                type="checkbox"
                checked={opts.fitToPage}
                onChange={(e) => setOpts((o) => ({ ...o, fitToPage: e.target.checked }))}
                className="w-5 h-5 accent-accent"
              />
            </label>
          )}

          <p className="text-xs text-text-secondary bg-accent-light p-2 rounded leading-relaxed">
            <strong>{t.tipBold}</strong> {t.tipBody}
          </p>
        </div>

        {/* Preview Column */}
        <div className="space-y-2 order-1 lg:order-2">
          <label className="block text-sm font-medium">{t.preview}</label>
          <div className="border border-border rounded-lg bg-bg-main p-2 sm:p-4 max-h-[40vh] lg:max-h-[60vh] overflow-auto flex justify-center">
            <div
              className="receipt-preview w-full max-w-[272px]"
              style={{
                background: "#fff",
                border: "1px solid var(--border)",
              }}
            >
              {useInvoice && invoiceData ? (
                <InvoiceReceipt invoice={invoiceData} />
              ) : receiptData ? (
                <Receipt sale={receiptData} />
              ) : (
                <p className="text-center text-text-secondary text-sm p-8">{t.noData}</p>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Footer */}
      <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2 sm:gap-3 mt-6 pt-4 border-t border-border">
        <Button variant="ghost" onClick={onClose} className="w-full sm:w-auto">
          {dict.app.common.cancel}
        </Button>
        <Button onClick={handlePrint} disabled={(!receiptData && !invoiceData) || !optionsValid} className="flex items-center justify-center gap-2 w-full sm:w-auto">
          <Printer className="w-4 h-4" />
          {t.printAction.replace("{n}", String(opts.copies))}
        </Button>
      </div>

      {/* Printable container — hidden on screen, revealed for print */}
      {(receiptData || invoiceData) && (
        <div className="print-receipt-container" aria-hidden="true">
          {renderCopiesCount.map((i) => (
            <div key={i} className={i > 0 ? "receipt-page-break" : undefined}>
              {useInvoice && invoiceData ? (
                <InvoiceReceipt invoice={invoiceData} />
              ) : receiptData ? (
                <Receipt sale={receiptData} />
              ) : null}
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

export type { PrintOptions };
