import { getActiveProvider } from "@/lib/ai/providers";
import { logger } from "@/lib/logger";
import type { StoreReport } from "./store-report";

/**
 * A short Arabic paragraph for the top of the emailed report: what went well,
 * what needs attention (shortages, lateness, unpaid credit, a sales drop).
 * The model only reads the numbers already computed in StoreReport — it never
 * calculates. Returns null when no AI key is configured or the call fails;
 * the report is sent without the paragraph rather than late.
 */
export async function writeReportSummary(report: StoreReport): Promise<string | null> {
  let provider;
  try {
    provider = getActiveProvider();
  } catch {
    return null;
  }
  const facts = {
    period: report.period,
    from: report.fromDate,
    to: report.toDate,
    sales: report.sales,
    byMethod: report.byMethod,
    topProducts: report.topProducts.slice(0, 5),
    outOfStock: report.lowStock.outOfStock,
    lowStock: report.lowStock.low,
    lowStockItems: report.lowStock.items.slice(0, 8).map((i) => `${i.name} (${i.qty})`),
    unpaidCredit: report.deferred,
    attendanceToday: report.attendanceDaily.map((a) => ({ name: a.name, status: a.status, lateMinutes: a.lateMinutes, in: a.firstIn })),
    attendance: report.attendanceSummary,
  };
  try {
    const res = await provider.chat({
      system:
        "أنت مساعد لصاحب محل في مصر. اكتب ملخص قصير جدًا بالعامية المصرية (3 إلى 5 جمل، من غير عناوين ولا نقاط ولا إيموجي) " +
        "عن تقرير المحل ده: إيه اللي ماشي كويس، وإيه المشاكل اللي محتاجة انتباه (نواقص، تأخير موظفين أو غياب، فلوس آجل، نزول في المبيعات أو المكسب)، " +
        "وخطوة واحدة عملية يعملها بكرة. استخدم الأرقام الموجودة بس زي ما هي، ما تحسبش أرقام جديدة ولا تخمّن. المبالغ بالجنيه.",
      messages: [{ role: "user", content: JSON.stringify(facts) }],
      tools: [],
      maxTokens: 2048,
      reasoningEffort: "low",
      temperature: 0.3,
      timeoutMs: 25_000,
    });
    const text = res.content?.trim();
    return text ? text : null;
  } catch (err) {
    logger.warn({ event: "report.ai_summary_failed", reason: err instanceof Error ? err.message : String(err) });
    return null;
  }
}
