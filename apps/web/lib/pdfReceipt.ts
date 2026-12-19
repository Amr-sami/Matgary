import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
// @ts-ignore — fontkit ships without types
import fontkit from "@pdf-lib/fontkit";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { embedPdfLogo, type PdfLogo } from "@/lib/pdfLogo";
import { receiptPaymentRows, type ReceiptPayment } from "@matgary/domain/receipt/payment";

export interface PdfInvoiceLine {
  productName: string;
  brand?: string;
  quantity: number;
  pricePerUnit: number;
  subtotal: number;
  lineDiscountAmount: number;
}

export interface PdfInvoiceData {
  invoiceId: string;
  saleDate: string; // ISO
  customerName?: string;
  customerPhone?: string;
  lines: PdfInvoiceLine[];
  cartSubtotal: number;
  orderDiscountAmount: number;
  totalPrice: number;
  /** آجل with a partial payment: what was paid now. When less than
   *  totalPrice the PDF prints PAID + ON ACCOUNT (the remaining debt). */
  amountPaid?: number;
  note?: string;
  shopName: string;
  shopPhone: string;
  /** Who rang the sale up — printed as CASHIER when given. */
  cashierName?: string;
  /** Doc 15 spec 13 §4.15: method + masked account, printed in English
   *  (Cash / Visa / InstaPay / Vodafone Cash; masks are ASCII). The send-pdf
   *  routes pass the body through as z.unknown(), so the helper's filtering
   *  is the validation. Never a confirmation status. */
  payment?: ReceiptPayment | null;
  /** Receipt identity (0065). Each field is optional; a blank value means
   *  the row is omitted entirely rather than printed as a placeholder. */
  shopAddress?: string;
  slogan?: string;
  taxRegistration?: string;
  taxCardNumber?: string;
  returnPolicy?: string;
  /** Short uppercase prefix stamped before the invoice short code in the
   *  footer reference (e.g. "INV" → "#INV-A1B2C3D4"). */
  referencePrefix?: string;
  /** Visibility toggles (0066). Undefined / omitted → treated as true, so
   *  pre-migration clients still print the text they send. Tax reg and tax
   *  card share a single toggle (showTaxInfo). */
  showAddress?: boolean;
  showSlogan?: boolean;
  showTaxInfo?: boolean;
  showReturnPolicy?: boolean;
  /** Per-row alignment overrides (0067). Missing key → center. */
  blockAlignments?: Record<string, "left" | "center" | "right">;
}

const PT_PER_MM = 2.83465;
const WIDTH_MM = 80;
const PAD_MM = 5;

const PAGE_W = WIDTH_MM * PT_PER_MM;
const PAD = PAD_MM * PT_PER_MM;
const CONTENT_W = PAGE_W - PAD * 2;
/** Logo box on the page (the stored file is ≤ 320 px, lib/logo-image). */
const LOGO_MAX_W = 24 * PT_PER_MM;
const LOGO_MAX_H = 20 * PT_PER_MM;

function fmtMoney(n: number): string {
  return `${n.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} EGP`;
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours() % 12 || 12)}:${pad(d.getMinutes())} ${d.getHours() >= 12 ? "PM" : "AM"}`;
}

const fontCache = new Map<string, Uint8Array>();
async function loadFont(file: string): Promise<Uint8Array> {
  const hit = fontCache.get(file);
  if (hit) return hit;
  const buf = new Uint8Array(await readFile(path.join(process.cwd(), "public", "fonts", file)));
  fontCache.set(file, buf);
  return buf;
}

const ARABIC = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/;

/**
 * The WhatsApp receipt, laid out like a till slip (owner sample 2026-12-19):
 * DejaVu Sans Mono, centred logo + shop name, dashed rules between blocks,
 * DATE / RECEIPT / CASHIER rows, each item as a bold name over "qty × unit"
 * and its amount, SUBTOTAL rows, a solid rule, a bold TOTAL and PAYMENT,
 * the return policy in bold, and THANK YOU FOR SHOPPING WITH US.
 *
 * Arabic runs use Cairo (DejaVu's mono Arabic is spaced out and unshaped).
 * The page is laid out twice — a dry run to measure, then for real — so the
 * strip is exactly as long as the receipt.
 *
 * `logo` is the store's own logo (see lib/pdfLogo) — resolved server-side,
 * never taken from the client payload. Null/absent → no logo.
 */
export async function generateReceiptPdf(
  data: PdfInvoiceData,
  logoSrc: PdfLogo | null = null,
  /** Tests: receives every string drawn, in order (embedded subset fonts
   *  leave no readable text in the PDF bytes). */
  trace?: string[],
): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);

  const arabicFont = await pdf.embedFont(await loadFont("Cairo.ttf"), { subset: true });
  let mono: PDFFont;
  let monoBold: PDFFont;
  try {
    mono = await pdf.embedFont(await loadFont("DejaVuSansMono.ttf"), { subset: true });
    monoBold = await pdf.embedFont(await loadFont("DejaVuSansMono-Bold.ttf"), { subset: true });
  } catch {
    mono = await pdf.embedFont(StandardFonts.Courier);
    monoBold = await pdf.embedFont(StandardFonts.CourierBold);
  }
  const logo = await embedPdfLogo(pdf, logoSrc);

  const aligns = data.blockAlignments ?? {};
  const alignFor = (key: string): "left" | "center" | "right" => {
    const v = aligns[key];
    return v === "left" || v === "right" ? v : "center";
  };
  const paymentRows = receiptPaymentRows(data.payment, "en");

  // One layout routine, run twice: page === null measures only.
  const layout = (page: PDFPage | null, top: number): number => {
    let y = top;
    const fontFor = (text: string, bold: boolean) =>
      ARABIC.test(text) ? arabicFont : bold ? monoBold : mono;
    const text = (t: string, x: number, size: number, font: PDFFont) => {
      // fontkit lays an Arabic run out right-to-left INCLUDING its digits,
      // so "١٤ يوم" came out as "٤١ يوم". Pre-reverse each digit run so the
      // second reversal puts it back.
      const out = font === arabicFont
        ? t.replace(/[0-9\u0660-\u0669\u06F0-\u06F9][0-9\u0660-\u0669\u06F0-\u06F9.,:/]*[0-9\u0660-\u0669\u06F0-\u06F9]/g, (m) => [...m].reverse().join(""))
        : t;
      if (page) trace?.push(t);
      page?.drawText(out, { x, y: y - size, size, font, color: rgb(0, 0, 0) });
    };
    const widthOf = (t: string, size: number, font: PDFFont) => font.widthOfTextAtSize(t, size);

    /** Greedy word wrap to `maxW`. */
    const wrap = (t: string, size: number, font: PDFFont, maxW: number): string[] => {
      const out: string[] = [];
      for (const para of t.split(/\r?\n/)) {
        const words = para.trim().split(/\s+/).filter(Boolean);
        let cur = "";
        for (const w of words) {
          const next = cur ? `${cur} ${w}` : w;
          if (cur && widthOf(next, size, font) > maxW) {
            out.push(cur);
            cur = w;
          } else cur = next;
        }
        if (cur) out.push(cur);
      }
      return out;
    };

    const line = (t: string, size: number, opts: { bold?: boolean; align?: "left" | "center" | "right"; gap?: number } = {}) => {
      const font = fontFor(t, !!opts.bold);
      for (const l of wrap(t, size, font, CONTENT_W)) {
        const w = widthOf(l, size, font);
        const a = opts.align ?? "center";
        const x = a === "center" ? (PAGE_W - w) / 2 : a === "left" ? PAD : PAGE_W - PAD - w;
        text(l, x, size, font);
        y -= size + (opts.gap ?? 3);
      }
    };

    const row = (left: string, right: string, size = 8.5, bold = false) => {
      const lf = fontFor(left, bold);
      const rf = fontFor(right, bold);
      const rw = widthOf(right, size, rf);
      // A long left side (an item detail) wraps rather than running under the amount.
      const lines = wrap(left, size, lf, CONTENT_W - rw - 8);
      lines.forEach((l, i) => {
        text(l, PAD, size, lf);
        if (i === 0) text(right, PAGE_W - PAD - rw, size, rf);
        y -= size + 4;
      });
      if (lines.length === 0) {
        text(right, PAGE_W - PAD - rw, size, rf);
        y -= size + 4;
      }
    };

    const dashed = () => {
      y -= 5;
      page?.drawLine({
        start: { x: PAD, y },
        end: { x: PAGE_W - PAD, y },
        thickness: 0.8,
        color: rgb(0, 0, 0),
        dashArray: [2.2, 1.6],
      });
      y -= 7;
    };
    const solid = () => {
      y -= 3;
      page?.drawLine({ start: { x: PAD, y }, end: { x: PAGE_W - PAD, y }, thickness: 1, color: rgb(0, 0, 0) });
      y -= 6;
    };

    // ── Header ────────────────────────────────────────────────────────────
    if (logo) {
      const scale = Math.min(LOGO_MAX_W / logo.width, LOGO_MAX_H / logo.height);
      const w = logo.width * scale;
      const h = logo.height * scale;
      page?.drawImage(logo, { x: (PAGE_W - w) / 2, y: y - h, width: w, height: h });
      y -= h + 8;
    }
    const showAddr = data.showAddress !== false;
    const showSlog = data.showSlogan !== false;
    const showTax = data.showTaxInfo !== false;
    line((data.shopName || "STORE").toUpperCase(), 12.5, { bold: true, align: alignFor("name"), gap: 4 });
    if (showAddr && data.shopAddress) {
      for (const r of data.shopAddress.split(/\r?\n/)) if (r.trim()) line(r.trim(), 8.5, { align: alignFor("address") });
    }
    if (data.shopPhone) line(`TEL: ${data.shopPhone}`, 8.5, { align: alignFor("phone") });
    if (showSlog && data.slogan) line(data.slogan, 8.5, { align: alignFor("slogan") });
    if (showTax && data.taxRegistration) line(`TAX REG: ${data.taxRegistration}`, 8, { align: alignFor("taxReg") });
    if (showTax && data.taxCardNumber) line(`TAX CARD: ${data.taxCardNumber}`, 8, { align: alignFor("taxCard") });

    // ── Meta ──────────────────────────────────────────────────────────────
    dashed();
    const prefix = (data.referencePrefix || "").trim().toUpperCase();
    const shortCode = data.invoiceId.slice(-10).toUpperCase();
    row("DATE", fmtDate(data.saleDate));
    row("RECEIPT", prefix ? `#${prefix}-${shortCode}` : `#${shortCode}`);
    if (data.cashierName?.trim()) row("CASHIER", data.cashierName.trim().slice(0, 40));
    if (data.customerName?.trim()) row("CUSTOMER", data.customerName.trim().slice(0, 40));
    if (data.customerPhone?.trim()) row("PHONE", data.customerPhone.trim().slice(0, 20));

    // ── Items ─────────────────────────────────────────────────────────────
    dashed();
    data.lines.forEach((l, i) => {
      line(l.productName || "—", 8.5, { bold: true, align: "left", gap: 3 });
      row(`${l.quantity} × ${fmtMoney(l.pricePerUnit)}`, fmtMoney(l.subtotal));
      if (l.brand) line(`BRAND: ${l.brand}`, 7.5, { align: "left" });
      if (l.lineDiscountAmount > 0) row("DISCOUNT", `- ${fmtMoney(l.lineDiscountAmount)}`);
      if (i < data.lines.length - 1) y -= 4;
    });

    // ── Totals ────────────────────────────────────────────────────────────
    dashed();
    const lineDiscounts = data.lines.reduce((a, l) => a + (l.lineDiscountAmount || 0), 0);
    row("SUBTOTAL", fmtMoney(data.cartSubtotal));
    if (lineDiscounts > 0) row("LINE DISCOUNTS", `- ${fmtMoney(lineDiscounts)}`);
    if (data.orderDiscountAmount > 0) row("DISCOUNT", `- ${fmtMoney(data.orderDiscountAmount)}`);
    solid();
    row("TOTAL", fmtMoney(data.totalPrice), 11.5, true);
    for (const r of paymentRows) row(r.label, r.value, 8.5, !!r.label);
    if (typeof data.amountPaid === "number" && data.amountPaid < data.totalPrice) {
      row("PAID", fmtMoney(data.amountPaid));
      row("ON ACCOUNT", fmtMoney(data.totalPrice - data.amountPaid), 8.5, true);
    }

    // ── Footer ────────────────────────────────────────────────────────────
    if (data.showReturnPolicy !== false && data.returnPolicy?.trim()) {
      dashed();
      for (const r of data.returnPolicy.split(/\r?\n/)) {
        if (r.trim()) line(r.trim(), 9, { bold: true, align: alignFor("returnPolicy"), gap: 4 });
      }
    }
    dashed();
    line("THANK YOU FOR SHOPPING WITH US", 8.5, { gap: 2 });
    return top - y;
  };

  const height = Math.max(PAD + layout(null, 0) + PAD, 200);
  const page = pdf.addPage([PAGE_W, height]);
  layout(page, height - PAD);
  return pdf.save();
}
