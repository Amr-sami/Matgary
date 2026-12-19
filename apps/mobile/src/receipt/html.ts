/**
 * Receipt → self-contained HTML.
 *
 * Source of truth is the web's `components/sales/InvoiceReceipt.tsx` +
 * `Receipt.tsx` and the print CSS block in `app/globals.css` (`.receipt-*`).
 * Same block order, same labels (`lib/receipt-strings.ts`), same dividers,
 * same money shape (`1,234.00 ج.م`) — a customer holding the phone PDF next
 * to a web print-out should not be able to tell them apart.
 *
 * Doc 06 §4.3: no Intl anywhere in here. Digits are grouped by `groupDigits`
 * from "@/lib/format" (plain string ops), dates are padded by hand.
 *
 * Fonts: Cairo is not bundled in the app, so the Arabic stack is the OS's —
 * Geeza Pro / Noto Naskh via `system-ui`. Latin monospace keeps the web's
 * Menlo/Courier look (Menlo ships on iOS).
 */

import { receiptPaymentRows, type ReceiptPayment } from "@matgary/domain";
import { groupDigits } from "@/lib/format";

export type ReceiptWidth = 58 | 80;

export type ReceiptLanguage = "ar" | "en" | "bilingual";
export type ReceiptLogoSize = "hidden" | "small" | "medium" | "large";
export type ReceiptFixedBlock =
  | "logo"
  | "shopInfo"
  | "purchaseDate"
  | "items"
  | "totals"
  | "loyalty"
  | "footer";
export type ReceiptBlockKey = ReceiptFixedBlock | `custom:${string}`;

/** The slice of GET /api/settings `.data` the receipt reads. */
export interface ReceiptSettings {
  shopName: string;
  shopPhone: string;
  receiptLanguage: ReceiptLanguage;
  receiptLogoSize: ReceiptLogoSize;
  receiptLogoUrl: string;
  receiptFooterText: string;
  receiptShowLoyalty: boolean;
  receiptBlockOrder: ReceiptBlockKey[];
  receiptCustomBlocks: Record<string, { text: string; align: "right" | "center" | "left" }>;
  receiptFontFamily?: string;
  /** Receipt identity (0065). Empty string → row omitted entirely. */
  receiptTaxRegistration?: string;
  receiptTaxCardNumber?: string;
  receiptSlogan?: string;
  receiptReturnPolicy?: string;
  receiptAddress?: string;
  receiptReferencePrefix?: string;
  /** Visibility toggles (0066). Default true; a filled field prints unless
   *  the toggle is off. */
  receiptShowAddress?: boolean;
  receiptShowSlogan?: boolean;
  receiptShowTaxInfo?: boolean;
  receiptShowReturnPolicy?: boolean;
  /** Per-row alignment overrides (0067). Missing key → center. */
  receiptBlockAlignments?: Record<string, "left" | "center" | "right">;
}

export const DEFAULT_RECEIPT_SETTINGS: ReceiptSettings = {
  shopName: "",
  shopPhone: "",
  receiptLanguage: "ar",
  receiptLogoSize: "medium",
  receiptLogoUrl: "",
  receiptFooterText: "",
  receiptShowLoyalty: true,
  receiptBlockOrder: ["logo", "shopInfo", "purchaseDate", "items", "totals", "loyalty", "footer"],
  receiptCustomBlocks: {},
  receiptTaxRegistration: "",
  receiptTaxCardNumber: "",
  receiptSlogan: "",
  receiptReturnPolicy: "",
  receiptAddress: "",
  receiptReferencePrefix: "",
  receiptShowAddress: true,
  receiptShowSlogan: true,
  receiptShowTaxInfo: true,
  receiptShowReturnPolicy: true,
  receiptBlockAlignments: {},
};

export interface ReceiptLine {
  productName: string;
  brand?: string | null;
  quantity: number;
  pricePerUnit: number;
  /** quantity × pricePerUnit, before the line discount. */
  subtotal: number;
  lineDiscountAmount: number;
}

/** Mirrors the web's ReceiptInvoiceData (SaleForm.tsx). */
export interface ReceiptSale {
  invoiceId: string;
  saleDate: Date;
  lines: ReceiptLine[];
  cartSubtotal: number;
  orderDiscountAmount: number;
  totalPrice: number;
  amountPaid?: number;
  loyaltyPointsRedeemed?: number;
  loyaltyCreditApplied?: number;
  loyaltyPointsEarned?: number;
  loyaltyPointsBalance?: number;
  loyaltyCreditBalance?: number;
  /** Doc 15 spec 13 §4.15: method + masked receiving account (instapay /
   *  wallet / card only); the customer's receipt never shows a status. */
  payment?: ReceiptPayment | null;
  /** Who rang the sale up — printed as CASHIER. */
  cashierName?: string;
  /** Printed as CUSTOMER when the cashier entered a name. */
  customerName?: string;
}

export interface BuildReceiptOptions {
  width: ReceiptWidth;
  /**
   * Pre-resolved `data:` URIs. The PDF renderer snapshots the page as soon as
   * layout settles, so a remote <img> races the snapshot and usually loses —
   * callers fetch and inline first (see share.ts). Omitted → the block is
   * skipped rather than printing a broken-image glyph.
   */
  logoDataUri?: string;
  qrDataUri?: string;
}

// ---------------------------------------------------------------------------
// Labels — copied verbatim from apps/web/lib/receipt-strings.ts.

const LABELS = {
  receipt: { en: "*** RECEIPT ***", ar: "*** فاتورة ***" },
  subtotal: { en: "SUBTOTAL", ar: "المجموع" },
  discount: { en: "DISCOUNT", ar: "الخصم" },
  lineDiscounts: { en: "LINE DISCOUNTS", ar: "خصومات الأصناف" },
  orderDiscount: { en: "ORDER DISCOUNT", ar: "خصم الفاتورة" },
  loyaltyPoints: { en: "POINTS REDEEMED", ar: "نقاط مستخدمة" },
  loyaltyCredit: { en: "CREDIT APPLIED", ar: "رصيد مستخدم" },
  loyaltyEarned: { en: "POINTS EARNED", ar: "نقاط مكتسبة" },
  walletBalance: { en: "WALLET BALANCE", ar: "رصيد المحفظة" },
  total: { en: "TOTAL", ar: "الإجمالي" },
  date: { en: "DATE", ar: "التاريخ" },
  receiptNo: { en: "RECEIPT", ar: "رقم الفاتورة" },
  cashier: { en: "CASHIER", ar: "الكاشير" },
  customer: { en: "CUSTOMER", ar: "العميل" },
  paid: { en: "PAID", ar: "مدفوع" },
  balance: { en: "ON ACCOUNT", ar: "متبقي على الحساب" },
  thankYou: { en: "THANK YOU FOR SHOPPING WITH US", ar: "شكراً لتسوقكم معنا" },
  brand: { en: "BRAND", ar: "الماركة" },
  tel: { en: "TEL", ar: "هاتف" },
  taxRegistration: { en: "TAX REG", ar: "س.ت" },
  taxCard: { en: "TAX CARD", ar: "ب.ض" },
} as const;

type LabelKey = keyof typeof LABELS;

function rl(key: LabelKey, lang: ReceiptLanguage): string {
  const pair = LABELS[key];
  if (lang === "ar") return pair.ar;
  if (lang === "en") return pair.en;
  return `${pair.en} · ${pair.ar}`;
}

// ---------------------------------------------------------------------------
// Formatting — deterministic, matches Receipt.tsx#formatMoney / formatReceiptDate.

/** 2300.5 → "2,300.50 EGP" ("ج.م" on an Arabic-only receipt) — always two decimals. */
export function receiptMoney(n: number, lang: ReceiptLanguage = "en"): string {
  const neg = n < 0;
  const cents = Math.round(Math.abs(n) * 100);
  const whole = Math.floor(cents / 100);
  const frac = String(cents % 100).padStart(2, "0");
  return `${neg ? "-" : ""}${groupDigits(whole)}.${frac} ${lang === "ar" ? "ج.م" : "EGP"}`;
}

/** "18/09/2026 - 07:32 PM" */
export function receiptDate(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const hh = pad(d.getHours() % 12 || 12);
  const ampm = d.getHours() >= 12 ? "PM" : "AM";
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} - ${hh}:${pad(d.getMinutes())} ${ampm}`;
}

/** Last 10 chars of the invoice id, upper-cased — the web's `shortCode`. */
export function receiptCode(sale: Pick<ReceiptSale, "invoiceId" | "saleDate">): string {
  const base = sale.invoiceId || String(sale.saleDate.getTime());
  return base.slice(-10).toUpperCase();
}

/** `{prefix}-{shortCode}` when prefix is set, otherwise the plain short code. */
export function receiptReference(
  sale: Pick<ReceiptSale, "invoiceId" | "saleDate">,
  settings: Pick<ReceiptSettings, "receiptReferencePrefix">,
): string {
  const code = receiptCode(sale);
  const prefix = (settings.receiptReferencePrefix || "").trim().toUpperCase();
  return prefix ? `${prefix}-${code}` : code;
}

/** What the web encodes in the QR: the invoice id when there is one. */
export function receiptQrPayload(sale: ReceiptSale, settings: ReceiptSettings): string {
  if (sale.invoiceId) return `INVOICE ${sale.invoiceId}`;
  const phone = settings.shopPhone.replace(/\D/g, "");
  return phone ? `tel:${phone}` : `RECEIPT ${receiptCode(sale)}`;
}

export function receiptLogoUrl(settings: ReceiptSettings, apiBaseUrl: string): string | null {
  if (settings.receiptLogoSize === "hidden") return null;
  // No fallback image: a store without its own logo prints no logo.
  const raw = settings.receiptLogoUrl;
  if (!raw) return null;
  if (/^(https?:|data:)/i.test(raw)) return raw;
  return `${apiBaseUrl.replace(/\/+$/, "")}/${raw.replace(/^\/+/, "")}`;
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** pre-wrap without depending on the CSS being honoured by every renderer. */
function escMultiline(s: string): string {
  return esc(s).replace(/\r?\n/g, "<br>");
}

const DIVIDER = `<div class="receipt-divider"></div>`;
const SOLID = `<div class="receipt-rule"></div>`;

function row(label: string, value: string, cls = ""): string {
  return `<div class="receipt-row${cls ? ` ${cls}` : ""}"><span>${label}</span><span class="num">${value}</span></div>`;
}

// ---------------------------------------------------------------------------

/**
 * Build the receipt page. Pure: no I/O, no globals, no `t()` — the labels
 * follow the tenant's receipt language setting, not the cashier's app locale,
 * because the paper goes home with the customer.
 */
export function buildReceiptHtml(
  sale: ReceiptSale,
  settings: ReceiptSettings,
  opts: BuildReceiptOptions,
): string {
  const lang = settings.receiptLanguage;
  const dir = lang === "ar" ? "rtl" : "ltr";
  const shopName = (settings.shopName || "STORE").toUpperCase();
  const shopPhone = settings.shopPhone || "";
  // Identity rows honor BOTH the text ("empty = hidden") AND the per-row
  // visibility toggle ("show flag off → hidden even when text is set"). Tax
  // reg + tax card share a single toggle. `?? true` defaults any undefined
  // flag to true so pre-migration clients still print their configured text.
  const showAddress = settings.receiptShowAddress ?? true;
  const showSlogan = settings.receiptShowSlogan ?? true;
  const showTaxInfo = settings.receiptShowTaxInfo ?? true;
  const showReturnPolicy = settings.receiptShowReturnPolicy ?? true;
  const shopAddress = showAddress ? (settings.receiptAddress || "").trim() : "";
  const slogan = showSlogan ? (settings.receiptSlogan || "").trim() : "";
  const taxReg = showTaxInfo ? (settings.receiptTaxRegistration || "").trim() : "";
  const taxCard = showTaxInfo ? (settings.receiptTaxCardNumber || "").trim() : "";
  const returnPolicy = showReturnPolicy ? (settings.receiptReturnPolicy || "").trim() : "";
  // Per-row alignment overrides (0067). Missing key → center (today's shape).
  // Returned as a CSS `text-align:…` snippet ready to drop into style="".
  const aligns = settings.receiptBlockAlignments ?? {};
  const alignCss = (key: string) => {
    const v = aligns[key];
    return v === "left" || v === "right" ? `text-align:${v}` : "text-align:center";
  };
  const code = receiptReference(sale, settings);

  const money = (n: number) => receiptMoney(n, lang);
  const lineDiscountsTotal = sale.lines.reduce((s, l) => s + l.lineDiscountAmount, 0);
  const showLoyalty =
    settings.receiptShowLoyalty &&
    ((sale.loyaltyPointsRedeemed ?? 0) > 0 ||
      (sale.loyaltyCreditApplied ?? 0) > 0 ||
      (sale.loyaltyPointsEarned ?? 0) > 0 ||
      sale.loyaltyPointsBalance !== undefined);

  // Item: name on its own line, then "qty × unit" with the line amount on
  // the far side — the sample's "Model …   3,295.00" row.
  const items = sale.lines
    .map((line) => {
      let html = `<div class="receipt-item-name" dir="auto">${esc(line.productName)}</div>`;
      const detail = `${line.quantity} × ${money(line.pricePerUnit)}`;
      html += row(`<span class="num receipt-item-detail">${detail}</span>`, money(line.subtotal), "receipt-item-row");
      if (line.brand) html += `<div class="receipt-item-sub" dir="auto">${rl("brand", lang)}: ${esc(line.brand)}</div>`;
      if (line.lineDiscountAmount > 0) html += row(`<span class="receipt-item-detail">${rl("discount", lang)}</span>`, `- ${money(line.lineDiscountAmount)}`, "receipt-item-row");
      return `<div class="receipt-item">${html}</div>`;
    })
    .join("");

  let totals = row(rl("subtotal", lang), money(sale.cartSubtotal));
  if (lineDiscountsTotal > 0) totals += row(rl("lineDiscounts", lang), `- ${money(lineDiscountsTotal)}`);
  if (sale.orderDiscountAmount > 0) totals += row(rl("orderDiscount", lang), `- ${money(sale.orderDiscountAmount)}`);
  if (showLoyalty && (sale.loyaltyPointsRedeemed ?? 0) > 0) totals += row(`${rl("loyaltyPoints", lang)} (×${sale.loyaltyPointsRedeemed})`, "—");
  if (showLoyalty && (sale.loyaltyCreditApplied ?? 0) > 0) totals += row(rl("loyaltyCredit", lang), `- ${money(sale.loyaltyCreditApplied ?? 0)}`);
  totals += SOLID;
  totals += row(rl("total", lang), money(sale.totalPrice), "receipt-total-row");
  for (const r of receiptPaymentRows(sale.payment, lang)) totals += row(esc(r.label), esc(r.value), r.label ? "receipt-pay-row" : "");
  if (typeof sale.amountPaid === "number" && sale.amountPaid < sale.totalPrice) {
    totals += row(rl("paid", lang), money(sale.amountPaid));
    totals += row(rl("balance", lang), money(sale.totalPrice - sale.amountPaid), "receipt-pay-row");
  }

  let loyalty = "";
  if (showLoyalty && ((sale.loyaltyPointsEarned ?? 0) > 0 || sale.loyaltyPointsBalance !== undefined)) {
    if ((sale.loyaltyPointsEarned ?? 0) > 0) loyalty += row(rl("loyaltyEarned", lang), `+${sale.loyaltyPointsEarned}`);
    if (sale.loyaltyPointsBalance !== undefined) {
      const credit = sale.loyaltyCreditBalance ? ` · ${money(sale.loyaltyCreditBalance)}` : "";
      loyalty += row(rl("walletBalance", lang), `${sale.loyaltyPointsBalance} pt${credit}`);
    }
  }

  // DATE / RECEIPT / CASHIER / CUSTOMER: label on one side, value on the other.
  let meta = row(rl("date", lang), receiptDate(sale.saleDate));
  meta += row(rl("receiptNo", lang), `#${esc(code)}`);
  if (sale.cashierName) meta += row(rl("cashier", lang), `<span dir="auto">${esc(sale.cashierName)}</span>`);
  if (sale.customerName) meta += row(rl("customer", lang), `<span dir="auto">${esc(sale.customerName)}</span>`);

  const fixed: Record<ReceiptFixedBlock, string> = {
    logo:
      settings.receiptLogoSize !== "hidden" && opts.logoDataUri
        ? `<img class="receipt-logo receipt-logo--${settings.receiptLogoSize}" src="${esc(opts.logoDataUri)}" alt="">`
        : "",
    shopInfo:
      `<div class="receipt-shop" dir="auto" style="${alignCss("name")}">${esc(shopName)}</div>` +
      (shopAddress ? `<div class="receipt-contact" dir="auto" style="${alignCss("address")}">${escMultiline(shopAddress)}</div>` : "") +
      (shopPhone ? `<div class="receipt-contact" style="${alignCss("phone")}">${rl("tel", lang)}: <span class="num">${esc(shopPhone)}</span></div>` : "") +
      (slogan ? `<div class="receipt-contact" dir="auto" style="${alignCss("slogan")}">${escMultiline(slogan)}</div>` : "") +
      (taxReg ? `<div class="receipt-contact" dir="auto" style="${alignCss("taxReg")}">${rl("taxRegistration", lang)}: <span class="num">${esc(taxReg)}</span></div>` : "") +
      (taxCard ? `<div class="receipt-contact" dir="auto" style="${alignCss("taxCard")}">${rl("taxCard", lang)}: <span class="num">${esc(taxCard)}</span></div>` : ""),
    purchaseDate: meta,
    items: `<div class="receipt-items">${items}</div>`,
    totals,
    loyalty,
    footer:
      (returnPolicy ? `<div class="receipt-policy" dir="auto" style="${alignCss("returnPolicy")}">${escMultiline(returnPolicy)}</div>` : "") +
      (settings.receiptFooterText ? `<div class="receipt-policy" dir="auto" style="${alignCss("footerText")}">${escMultiline(settings.receiptFooterText)}</div>` : "") +
      (returnPolicy || settings.receiptFooterText ? DIVIDER : "") +
      `<div class="receipt-thankyou">${rl("thankYou", lang)}</div>`,
  };

  const blocks: string[] = [];
  const order = settings.receiptBlockOrder?.length ? settings.receiptBlockOrder : DEFAULT_RECEIPT_SETTINGS.receiptBlockOrder;
  for (const key of order) {
    if (key.startsWith("custom:")) {
      const custom = settings.receiptCustomBlocks?.[key.slice(7)];
      if (!custom || !custom.text.trim()) continue;
      blocks.push(`<div class="receipt-custom-block" style="text-align:${esc(custom.align)}" dir="auto">${escMultiline(custom.text)}</div>`);
      continue;
    }
    const html = fixed[key as ReceiptFixedBlock];
    if (html) blocks.push(html);
  }

  // Dashed rule between blocks, except straight after the logo (the logo and
  // the shop name read as one header, as on the sample).
  const keys: string[] = [];
  for (const key of order) {
    if (key.startsWith("custom:")) {
      const c = settings.receiptCustomBlocks?.[key.slice(7)];
      if (c && c.text.trim()) keys.push(key);
    } else if (fixed[key as ReceiptFixedBlock]) keys.push(key);
  }
  const body = blocks
    .map((b, i) => `<div>${b}${i < blocks.length - 1 && keys[i] !== "logo" ? DIVIDER : ""}</div>`)
    .join("");

  return `<!DOCTYPE html>
<html lang="${lang === "en" ? "en" : "ar"}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=${opts.width}mm, initial-scale=1">
<title>${esc(code)}</title>
<style>${receiptCss(opts.width, dir)}</style>
</head>
<body><div class="receipt" dir="${dir}">${body}</div></body>
</html>`;
}

// ---------------------------------------------------------------------------
// CSS — globals.css `.receipt-*` print rules, with the 58mm variant scaled.

function receiptCss(width: ReceiptWidth, dir: "rtl" | "ltr"): string {
  // 80mm roll → 72mm printable (globals.css); 58mm roll → 50mm printable.
  const content = width === 80 ? 72 : 50;
  const scale = width === 80 ? 1 : 0.86;
  const px = (n: number) => `${Math.round(n * scale * 10) / 10}px`;
  // Logos print small (sample: ~22 mm wide); the stored file is ≤ 320 px.
  const logo = width === 80 ? { small: 16, medium: 24, large: 34 } : { small: 12, medium: 18, large: 26 };
  const qr = width === 80 ? 20 : 16;
  // The sample receipt's face: DejaVu Sans Mono. iOS ships Menlo, which IS
  // DejaVu Sans Mono under another name; Android's "monospace" is its
  // sibling Droid Sans Mono. Arabic falls through to the OS's naskh.
  const mono = `'DejaVu Sans Mono', 'Menlo', 'Droid Sans Mono', 'Consolas', 'Courier New', monospace`;
  const arabic = `'Geeza Pro', 'Noto Naskh Arabic', 'Noto Sans Arabic', system-ui, sans-serif`;
  // Arabic code points go to a real naskh face (RcptAr), never to a mono
  // font's spaced-out Arabic glyphs (DejaVu Sans Mono has some); everything
  // else falls through to the mono stack.
  const base = `RcptAr, ${mono}, ${arabic}`;
  const ls = (n: string) => (dir === "ltr" ? ` letter-spacing: ${n};` : "");

  return `
@font-face {
  font-family: RcptAr;
  src: local('Geeza Pro'), local('GeezaPro'), local('Noto Naskh Arabic'), local('NotoNaskhArabic-Regular'), local('Noto Sans Arabic'), local('Droid Arabic Naskh'), local('Arial');
  unicode-range: U+0600-06FF, U+0750-077F, U+08A0-08FF, U+FB50-FDFF, U+FE70-FEFF;
}
@font-face {
  font-family: RcptAr;
  font-weight: 700;
  src: local('Geeza Pro Bold'), local('GeezaPro-Bold'), local('Noto Naskh Arabic Bold'), local('NotoNaskhArabic-Bold'), local('Noto Sans Arabic Bold'), local('Arial Bold');
  unicode-range: U+0600-06FF, U+0750-077F, U+08A0-08FF, U+FB50-FDFF, U+FE70-FEFF;
}
@page { size: ${width}mm auto; margin: 0; }
html, body { margin: 0; padding: 0; background: #fff; }
body { width: ${width}mm; direction: ltr; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.receipt {
  width: ${content}mm; margin: 0 auto; padding: 5mm 3mm 6mm; box-sizing: content-box;
  font-family: ${base}; font-size: ${px(12.5)}; line-height: 1.45; color: #000; background: #fff;
  font-weight: 400; direction: ${dir}; word-break: break-word;
}
.num { font-family: RcptAr, ${mono}; font-variant-numeric: tabular-nums; direction: ltr; unicode-bidi: isolate; }
.receipt-logo { display: block; height: auto; object-fit: contain; margin: 0 auto 6px; }
.receipt-logo--small  { max-width: ${logo.small}mm;  max-height: ${logo.small}mm; }
.receipt-logo--medium { max-width: ${logo.medium}mm; max-height: ${logo.medium}mm; }
.receipt-logo--large  { max-width: ${logo.large}mm; max-height: ${logo.large}mm; }
.receipt-shop { text-align: center; font-size: ${px(17)}; font-weight: 700; text-transform: uppercase;${ls("1px")} margin: 2px 0 3px; }
.receipt-contact { text-align: center; font-size: ${px(11.5)}; margin: 0; }
.receipt-divider { margin: 7px 0; border-top: 1.5px dashed #000; height: 0; overflow: hidden; }
.receipt-rule { margin: 6px 0 5px; border-top: 1.5px solid #000; height: 0; overflow: hidden; }
.receipt-row { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; padding: 1px 0; font-variant-numeric: tabular-nums; }
.receipt-row > span:first-child { flex: 1 1 auto; min-width: 0; }
.receipt-row > span:last-child { flex: 0 0 auto; white-space: nowrap; }
.receipt-item { margin: 0 0 6px; }
.receipt-item:last-child { margin-bottom: 0; }
.receipt-item-name { font-weight: 700; }
.receipt-item-detail { font-weight: 400; }
.receipt-item-sub { font-size: ${px(11)}; }
.receipt-total-row { font-size: ${px(16)}; font-weight: 700;${ls("0.5px")} padding: 1px 0 3px; }
.receipt-pay-row { font-weight: 700; }
.receipt-policy { text-align: center; font-size: ${px(12.5)}; font-weight: 700; line-height: 1.6; margin: 2px 0; }
.receipt-thankyou { text-align: center; font-size: ${px(12.5)}; font-weight: 400;${ls("0.5px")} text-transform: uppercase; margin: 2px 0; }
.receipt-custom-block { font-size: ${px(11.5)}; margin: 2px 0; line-height: 1.5; }
.receipt-qr { display: flex; justify-content: center; align-items: center; margin: 6px auto 2px; }
.receipt-qr-img { width: ${qr}mm; height: ${qr}mm; image-rendering: pixelated; }
`;
}

// ---------------------------------------------------------------------------
// Page geometry for the PDF — expo-print has no "auto" height, so estimate.

const MM_TO_PT = 72 / 25.4;

/**
 * Characters that fit on one line of a given column before it wraps.
 * Item names are uppercase + letter-spaced in the ~45mm name column (the
 * amount column takes the rest), so they wrap far sooner than the row math
 * suggests; footer / custom text runs the full width at a smaller size.
 */
const CHARS_PER_LINE = {
  80: { name: 20, text: 34 },
  58: { name: 15, text: 25 },
} as const;

/** Lines a block of text occupies once wrapped, counting explicit breaks. */
export function wrappedLines(text: string, charsPerLine: number): number {
  return text
    .split(/\r?\n/)
    .reduce((n, para) => n + Math.max(1, Math.ceil(para.trim().length / charsPerLine)), 0);
}

/**
 * A roll printer cuts where the content ends; a PDF needs a page height up
 * front. Estimate the lines the layout will emit — wrapped, not just rows —
 * and size the page with headroom, so the shared file is a receipt-shaped
 * strip rather than a receipt floating on a Letter sheet. A white tail is
 * harmless; a page break through the totals is not, so the estimate errs long.
 */
export function receiptPageSize(
  sale: ReceiptSale,
  settings: ReceiptSettings,
  opts: BuildReceiptOptions,
): { width: number; height: number } {
  const scale = opts.width === 80 ? 1 : 0.86;
  const lineMm = 6.5 * scale;
  const fit = CHARS_PER_LINE[opts.width];
  let rows = 0;
  rows += 3; // shop name + contact
  rows += 2 + (sale.cashierName ? 1 : 0) + (sale.customerName ? 1 : 0); // DATE / RECEIPT / CASHIER / CUSTOMER
  for (const l of sale.lines) {
    rows += wrappedLines(l.productName, fit.text) + 1; // name, then qty × unit
    if (l.brand) rows += wrappedLines(l.brand, fit.text);
    if (l.lineDiscountAmount > 0) rows += 1;
  }
  const policy = (settings.receiptShowReturnPolicy ?? true) ? (settings.receiptReturnPolicy || "").trim() : "";
  if (policy) rows += 1 + wrappedLines(policy, fit.text);
  rows += 4; // subtotal, discounts, total
  if (typeof sale.amountPaid === "number" && sale.amountPaid < sale.totalPrice) rows += 2;
  rows += receiptPaymentRows(sale.payment, settings.receiptLanguage).length;
  if (settings.receiptShowLoyalty) rows += 3;
  rows += 4; // thank you + eta + code
  if (settings.receiptFooterText) rows += 1 + wrappedLines(settings.receiptFooterText, fit.text);
  for (const key of settings.receiptBlockOrder ?? []) {
    if (key.startsWith("custom:")) {
      const c = settings.receiptCustomBlocks?.[key.slice(7)];
      if (c?.text.trim()) rows += 1 + wrappedLines(c.text, fit.text);
    }
  }
  const blocks = (settings.receiptBlockOrder ?? DEFAULT_RECEIPT_SETTINGS.receiptBlockOrder).length;
  let heightMm = rows * lineMm + blocks * 3 + 8 /* padding */;
  const logoSize = settings.receiptLogoSize;
  if (opts.logoDataUri && logoSize !== "hidden") {
    const logo = opts.width === 80 ? { small: 16, medium: 24, large: 34 } : { small: 12, medium: 18, large: 26 };
    heightMm += logo[logoSize] + 2;
  }
  if (opts.qrDataUri) heightMm += (opts.width === 80 ? 20 : 16) + 4;
  // 25% headroom: wrapping and font metrics differ per OS renderer, and the
  // cost of over-estimating is blank paper at the bottom of the PDF.
  heightMm = Math.max(heightMm * 1.25, 90);
  return {
    width: Math.round(opts.width * MM_TO_PT),
    height: Math.round(heightMm * MM_TO_PT),
  };
}
