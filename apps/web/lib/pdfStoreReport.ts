// Store report PDF (daily / weekly / monthly), A4 portrait, Arabic, RTL.
//
// Same toolkit as the inventory-count PDF (pdf-lib + fontkit + the Cairo TTF
// that ships for receipts). Arabic runs and numbers are drawn as separate
// strings so the bidi order never depends on the PDF viewer.

import { PDFDocument, PDFFont, PDFPage, rgb } from "pdf-lib";
// @ts-ignore — fontkit ships without types
import fontkit from "@pdf-lib/fontkit";
import { readFile } from "node:fs/promises";
import path from "node:path";

import type { StoreReport } from "@/lib/reports/store-report";

const A4 = { w: 595.28, h: 841.89 };
const M = 40;
const RIGHT = A4.w - M;
const WIDTH = A4.w - 2 * M;

const INK = rgb(0.102, 0.102, 0.102);
const MUTED = rgb(0.42, 0.42, 0.42);
const LINE = rgb(0.91, 0.894, 0.863);
const ACCENT = rgb(0.071, 0.012, 0.89);
const GOOD = rgb(0.118, 0.518, 0.286);
const BAD = rgb(0.753, 0.224, 0.169);
const WARN = rgb(0.792, 0.208, 0);

const TITLES: Record<StoreReport["period"], string> = {
  daily: "التقرير اليومي",
  weekly: "التقرير الأسبوعي",
  monthly: "التقرير الشهري",
};

const METHOD: Record<string, string> = {
  cash: "كاش",
  card: "كارت",
  instapay: "إنستاباي",
  wallet: "محفظة",
  deferred: "آجل",
};

const STATUS: Record<string, string> = {
  on_time: "في الميعاد",
  late: "متأخر",
  absent: "غايب",
  leave: "إجازة",
  no_schedule: "حضر",
};

let fontBytes: Uint8Array | null = null;
async function loadCairo(): Promise<Uint8Array> {
  if (!fontBytes) fontBytes = new Uint8Array(await readFile(path.join(process.cwd(), "public", "fonts", "Cairo.ttf")));
  return fontBytes;
}

const money = (n: number) => Math.round(n).toLocaleString("en-US");

/**
 * fontkit lays an Arabic string out right-to-left as one run, which also
 * reverses digit runs and mirrors nothing. For strings that contain Arabic we
 * pre-reverse every number run and swap brackets so the page reads correctly.
 */
const ARABIC = /[\u0600-\u06FF]/;
function bidi(t: string): string {
  if (!ARABIC.test(t)) return t;
  return t
    // Each left-to-right run (Latin words, numbers, and the spaces between
    // them) is reversed whole, so it reads correctly after the RTL layout.
    .replace(/[A-Za-z0-9][A-Za-z0-9.,:%/+\-]*(?:\s+[A-Za-z0-9][A-Za-z0-9.,:%/+\-]*)*/g, (run) =>
      [...run].reverse().join(""),
    )
    .replace(/[()]/g, (c) => (c === "(" ? ")" : "("));
}

export function storeReportFilename(r: StoreReport): string {
  const kind = r.period === "daily" ? "daily" : r.period === "weekly" ? "weekly" : "monthly";
  const span = r.fromDate === r.toDate ? r.fromDate : `${r.fromDate}_${r.toDate}`;
  return `storo-${kind}-report-${span}.pdf`;
}

export async function generateStoreReportPdf(r: StoreReport, aiSummary: string | null): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(`${TITLES[r.period]} — ${r.storeName}`);
  pdf.setCreator("Storo");
  const font = await pdf.embedFont(await loadCairo(), { subset: true });

  let page: PDFPage = pdf.addPage([A4.w, A4.h]);
  let y = A4.h - M;

  const width = (t: string, size: number, f: PDFFont = font) => f.widthOfTextAtSize(t, size);
  const drawR = (raw: string, x: number, yy: number, size = 10, color = INK) => {
    const t = bidi(raw);
    page.drawText(t, { x: x - width(t, size), y: yy, size, font, color });
  };
  const drawL = (raw: string, x: number, yy: number, size = 10, color = INK) =>
    page.drawText(bidi(raw), { x, y: yy, size, font, color });
  const rule = (yy: number, color = LINE, thickness = 0.6) =>
    page.drawLine({ start: { x: M, y: yy }, end: { x: RIGHT, y: yy }, thickness, color });

  const ensure = (h: number) => {
    if (y - h < M + 20) {
      page = pdf.addPage([A4.w, A4.h]);
      y = A4.h - M;
    }
  };

  /** Wrap Arabic text into lines that fit `maxW` (word boundaries). */
  const wrap = (text: string, size: number, maxW: number): string[] => {
    const out: string[] = [];
    for (const para of text.split(/\n+/)) {
      let line = "";
      for (const word of para.split(/\s+/).filter(Boolean)) {
        const next = line ? `${line} ${word}` : word;
        if (width(next, size) > maxW && line) {
          out.push(line);
          line = word;
        } else line = next;
      }
      if (line) out.push(line);
    }
    return out;
  };

  const section = (title: string) => {
    ensure(40);
    y -= 14;
    drawR(title, RIGHT, y, 13, INK);
    y -= 8;
    rule(y, INK, 1);
    y -= 16;
  };

  /** A right-to-left table: first column is the rightmost. */
  const table = (cols: Array<{ title: string; w: number; num?: boolean }>, rows: Array<Array<{ t: string; color?: ReturnType<typeof rgb> }>>) => {
    const header = () => {
      ensure(22);
      let x = RIGHT;
      for (const c of cols) {
        drawR(c.title, x - 4, y, 9, MUTED);
        x -= c.w * WIDTH;
      }
      y -= 6;
      rule(y);
      y -= 13;
    };
    header();
    for (const row of rows) {
      if (y - 18 < M + 20) {
        page = pdf.addPage([A4.w, A4.h]);
        y = A4.h - M;
        header();
      }
      let x = RIGHT;
      row.forEach((cell, i) => {
        const c = cols[i];
        const cw = c.w * WIDTH;
        let t = cell.t;
        while (t.length > 1 && width(t, 10) > cw - 8) t = t.slice(0, -1);
        drawR(t, x - 4, y, 10, cell.color ?? INK);
        x -= cw;
      });
      y -= 6;
      rule(y);
      y -= 13;
    }
  };

  // ── Header ────────────────────────────────────────────────────────────
  drawR(TITLES[r.period], RIGHT, y - 6, 22, INK);
  drawL("Storo", M, y - 4, 16, ACCENT);
  y -= 30;
  drawR(r.storeName, RIGHT, y, 12, MUTED);
  const span = r.fromDate === r.toDate ? r.fromDate : `${r.fromDate}  -  ${r.toDate}`;
  drawL(span, M, y, 10, MUTED);
  y -= 14;
  drawL(`${r.generatedAt}`, M, y, 8, MUTED);
  y -= 10;
  rule(y, INK, 1.2);
  y -= 10;

  // ── KPI grid ──────────────────────────────────────────────────────────
  const s = r.sales;
  const kpis: Array<{ label: string; value: string; color?: ReturnType<typeof rgb> }> = [
    { label: "المبيعات (ج)", value: money(s.revenue) },
    { label: "عدد الفواتير", value: String(s.invoices) },
    { label: "صافي المكسب (ج)", value: money(s.netProfit), color: s.netProfit >= 0 ? GOOD : BAD },
    { label: "المصاريف (ج)", value: money(s.expenses) },
    { label: "مجمل الربح (ج)", value: money(s.grossProfit) },
    { label: "الخصومات (ج)", value: money(s.discounts) },
    { label: "المرتجعات", value: String(s.returns) },
    {
      label: r.period === "daily" ? "مقارنة بأمس" : r.period === "weekly" ? "مقارنة بالأسبوع اللي قبله" : "مقارنة بالشهر اللي قبله",
      value: s.changePct == null ? "—" : `${s.changePct > 0 ? "+" : ""}${s.changePct}%`,
      color: s.changePct == null ? MUTED : s.changePct >= 0 ? GOOD : BAD,
    },
  ];
  const cellW = WIDTH / 4;
  for (let row = 0; row < 2; row++) {
    ensure(58);
    for (let i = 0; i < 4; i++) {
      const k = kpis[row * 4 + i];
      const xR = RIGHT - i * cellW;
      page.drawRectangle({ x: xR - cellW + 4, y: y - 46, width: cellW - 8, height: 50, borderColor: LINE, borderWidth: 0.8 });
      drawR(k.label, xR - 10, y - 12, 8, MUTED);
      drawR(k.value, xR - 10, y - 36, 16, k.color ?? INK);
    }
    y -= 58;
  }

  // ── AI summary ────────────────────────────────────────────────────────
  if (aiSummary) {
    section("ملخص المساعد الذكي");
    for (const line of wrap(aiSummary, 10.5, WIDTH - 6)) {
      ensure(18);
      drawR(line, RIGHT, y, 10.5, INK);
      y -= 17;
    }
    y -= 4;
  }

  // ── Sales by payment method ───────────────────────────────────────────
  section("المبيعات حسب طريقة الدفع");
  if (r.byMethod.length === 0) {
    drawR("مفيش مبيعات في الفترة دي.", RIGHT, y, 10, MUTED);
    y -= 18;
  } else {
    table(
      [
        { title: "طريقة الدفع", w: 0.6 },
        { title: "المبلغ (ج)", w: 0.4, num: true },
      ],
      r.byMethod.map((m) => [{ t: METHOD[m.method] ?? m.method }, { t: money(m.amount) }]),
    );
  }

  // ── Day by day (weekly / monthly) ─────────────────────────────────────
  if (r.days.length > 0) {
    const days = r.period === "monthly" ? r.days.filter((d) => d.count > 0 || d.revenue > 0) : r.days;
    section("يوم بيوم");
    if (days.length === 0) {
      drawR("مفيش مبيعات في الفترة دي.", RIGHT, y, 10, MUTED);
      y -= 18;
    } else {
      table(
        [
          { title: "اليوم", w: 0.4, num: true },
          { title: "عدد الفواتير", w: 0.25, num: true },
          { title: "المبيعات (ج)", w: 0.35, num: true },
        ],
        days.map((d) => [{ t: d.date }, { t: String(d.count) }, { t: money(d.revenue) }]),
      );
    }
  }

  // ── Top products ──────────────────────────────────────────────────────
  if (r.topProducts.length > 0) {
    section("أكتر الأصناف بيعًا");
    table(
      [
        { title: "الصنف", w: 0.55 },
        { title: "الكمية", w: 0.2, num: true },
        { title: "المبيعات (ج)", w: 0.25, num: true },
      ],
      r.topProducts.map((p) => [{ t: p.name }, { t: String(p.qty) }, { t: money(p.revenue) }]),
    );
  }

  // ── Stock shortages ───────────────────────────────────────────────────
  section("النواقص");
  ensure(20);
  drawR(`خلصت: ${r.lowStock.outOfStock}`, RIGHT, y, 10, r.lowStock.outOfStock > 0 ? BAD : INK);
  drawR(`قربت تخلص: ${r.lowStock.low}`, RIGHT - 120, y, 10, r.lowStock.low > 0 ? WARN : INK);
  y -= 20;
  if (r.lowStock.items.length > 0) {
    table(
      [
        { title: "الصنف", w: 0.6 },
        { title: "الكمية الحالية", w: 0.2, num: true },
        { title: "حد التنبيه", w: 0.2, num: true },
      ],
      r.lowStock.items.map((i) => [
        { t: i.name },
        { t: String(i.qty), color: i.qty <= 0 ? BAD : WARN },
        { t: String(i.threshold) },
      ]),
    );
  }

  // ── Unpaid credit ─────────────────────────────────────────────────────
  section("الآجل اللي لسه ما اتدفعش");
  ensure(20);
  drawR(`عدد الفواتير: ${r.deferred.count}`, RIGHT, y, 10);
  drawR(`المتبقي: ${money(r.deferred.outstanding)} ج`, RIGHT - 160, y, 10, r.deferred.outstanding > 0 ? WARN : INK);
  y -= 20;

  // ── Attendance ────────────────────────────────────────────────────────
  section("الحضور");
  if (r.period === "daily") {
    if (r.attendanceDaily.length === 0) {
      drawR("مفيش حضور متسجل النهارده.", RIGHT, y, 10, MUTED);
      y -= 18;
    } else {
      table(
        [
          { title: "الموظف", w: 0.3 },
          { title: "الحالة", w: 0.2 },
          { title: "الميعاد", w: 0.15, num: true },
          { title: "دخل", w: 0.12, num: true },
          { title: "خرج", w: 0.11, num: true },
          { title: "تأخير (د)", w: 0.12, num: true },
        ],
        r.attendanceDaily.map((a) => [
          { t: a.name },
          {
            t: STATUS[a.status] ?? a.status,
            color: a.status === "late" ? WARN : a.status === "absent" ? BAD : a.status === "on_time" ? GOOD : INK,
          },
          { t: a.shiftStart ?? "—" },
          { t: a.firstIn ?? "—" },
          { t: a.lastOut ?? "—" },
          { t: a.lateMinutes > 0 ? String(a.lateMinutes) : "—", color: a.lateMinutes > 0 ? WARN : INK },
        ]),
      );
    }
  } else if (r.attendanceSummary.length === 0) {
    drawR("مفيش حضور متسجل في الفترة دي.", RIGHT, y, 10, MUTED);
    y -= 18;
  } else {
    table(
      [
        { title: "الموظف", w: 0.3 },
        { title: "أيام حضور", w: 0.14, num: true },
        { title: "أيام تأخير", w: 0.14, num: true },
        { title: "دقايق تأخير", w: 0.14, num: true },
        { title: "غياب", w: 0.14, num: true },
        { title: "إجازة", w: 0.14, num: true },
      ],
      r.attendanceSummary.map((a) => [
        { t: a.name },
        { t: String(a.daysPresent) },
        { t: String(a.daysLate), color: a.daysLate > 0 ? WARN : INK },
        { t: String(a.lateMinutes), color: a.lateMinutes > 0 ? WARN : INK },
        { t: String(a.daysAbsent), color: a.daysAbsent > 0 ? BAD : INK },
        { t: String(a.daysLeave) },
      ]),
    );
  }

  // ── Footer on every page ──────────────────────────────────────────────
  const pages = pdf.getPages();
  pages.forEach((p, i) => {
    const t = `${i + 1} / ${pages.length}`;
    p.drawText(t, { x: M, y: 22, size: 8, font, color: MUTED });
    const brand = "ستورو · نظام إدارة المتاجر";
    p.drawText(brand, { x: RIGHT - font.widthOfTextAtSize(brand, 8), y: 22, size: 8, font, color: MUTED });
  });

  return pdf.save();
}
