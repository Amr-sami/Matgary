import { sql } from "drizzle-orm";

import { withTenant } from "@/lib/db";
import { sendMail } from "@/lib/mailer";
import { logger } from "@/lib/logger";
import { generateStoreReportPdf, storeReportFilename } from "@/lib/pdfStoreReport";
import { writeReportSummary } from "./ai-summary";
import { buildStoreReport, type ReportPeriod } from "./store-report";

/**
 * Who gets store emails (reports, stock-count results): the owner and every
 * admin-level member (lib/permissions.ts LEVEL_PERMISSIONS.admin holds
 * view_profit). Staff sign in with "user@store" handles that are not real
 * mailboxes, so only addresses with a dotted domain are kept.
 */
export async function storeEmailRecipients(tenantId: string): Promise<string[]> {
  const rows = (await withTenant(tenantId, (tx) =>
    tx.execute(sql`
      select distinct lower(u.email) as email
      from tenant_members m
      join users u on u.id = m.user_id
      where m.tenant_id = ${tenantId}
        and (m.role = 'owner' or 'view_profit' = any(m.permissions))`),
  )) as unknown;
  const list = (Array.isArray(rows) ? rows : ((rows as { rows?: unknown[] })?.rows ?? [])) as Array<{ email: string | null }>;
  return list
    .map((r) => (r.email ?? "").trim())
    .filter((e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e));
}

/**
 * Same audience as `storeEmailRecipients`, with each address's `view_cost`
 * (owner implicit). Used by emails whose content carries unit cost (the
 * stock-count result: value impact = delta × cost price, SEC-09).
 */
export async function storeEmailAudience(
  tenantId: string,
): Promise<Array<{ email: string; seesCost: boolean }>> {
  const rows = (await withTenant(tenantId, (tx) =>
    tx.execute(sql`
      select lower(u.email) as email,
             bool_or(m.role = 'owner' or 'view_cost' = any(m.permissions)) as sees_cost
      from tenant_members m
      join users u on u.id = m.user_id
      where m.tenant_id = ${tenantId}
        and (m.role = 'owner' or 'view_profit' = any(m.permissions))
      group by lower(u.email)`),
  )) as unknown;
  const list = (Array.isArray(rows) ? rows : ((rows as { rows?: unknown[] })?.rows ?? [])) as Array<{
    email: string | null;
    sees_cost: boolean | null;
  }>;
  return list
    .map((r) => ({ email: (r.email ?? "").trim(), seesCost: r.sees_cost === true }))
    .filter((r) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r.email));
}

const SUBJECT: Record<ReportPeriod, string> = {
  daily: "التقرير اليومي",
  weekly: "التقرير الأسبوعي",
  monthly: "التقرير الشهري",
};

/** Build the report, write the AI paragraph, render the PDF and email it. */
export async function sendStoreReportEmail(
  tenantId: string,
  period: ReportPeriod,
  opts: { to?: string[] } = {},
): Promise<{ sentTo: string[]; failed: string[] }> {
  const to = opts.to ?? (await storeEmailRecipients(tenantId));
  if (to.length === 0) return { sentTo: [], failed: [] };

  const report = await buildStoreReport(tenantId, period);
  const ai = await writeReportSummary(report);
  const pdf = await generateStoreReportPdf(report, ai);
  const span = report.fromDate === report.toDate ? report.fromDate : `${report.fromDate} - ${report.toDate}`;
  const subject = `${SUBJECT[period]} · ${report.storeName} · ${span}`;
  const fmt = (n: number) => Math.round(n).toLocaleString("en-US");
  const lines = [
    `${SUBJECT[period]} لـ ${report.storeName} (${span})`,
    "",
    `المبيعات: ${fmt(report.sales.revenue)} ج · ${report.sales.invoices} فاتورة`,
    `صافي المكسب: ${fmt(report.sales.netProfit)} ج`,
    `النواقص: ${report.lowStock.outOfStock} خلصت · ${report.lowStock.low} قربت تخلص`,
    "",
    "التقرير كامل في ملف الـ PDF المرفق.",
  ];
  const html = `<!doctype html><html lang="ar" dir="rtl"><body style="margin:0;padding:24px;font-family:Tahoma,Arial,sans-serif;color:#1A1A1A;text-align:right" dir="rtl">
<div style="max-width:520px">
<p style="font-size:22px;font-weight:800;color:#1203E3;margin:0 0 16px">ستورو</p>
<p style="font-size:18px;font-weight:800;margin:0 0 4px">${SUBJECT[period]}</p>
<p style="font-size:14px;color:#6B6B6B;margin:0 0 16px">${report.storeName} · ${span}</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="font-size:15px;line-height:2">
<tr><td style="color:#6B6B6B;padding-left:16px">المبيعات</td><td style="font-weight:800">${fmt(report.sales.revenue)} ج · ${report.sales.invoices} فاتورة</td></tr>
<tr><td style="color:#6B6B6B;padding-left:16px">صافي المكسب</td><td style="font-weight:800">${fmt(report.sales.netProfit)} ج</td></tr>
<tr><td style="color:#6B6B6B;padding-left:16px">النواقص</td><td style="font-weight:800">${report.lowStock.outOfStock} خلصت · ${report.lowStock.low} قربت تخلص</td></tr>
</table>
<p style="font-size:14px;color:#6B6B6B;margin:16px 0 0">التقرير كامل في ملف الـ PDF المرفق.</p>
</div></body></html>`;

  const sentTo: string[] = [];
  const failed: string[] = [];
  for (const addr of to) {
    const res = await sendMail({
      to: addr,
      subject,
      text: lines.join("\n"),
      html,
      attachments: [{ filename: storeReportFilename(report), content: pdf, contentType: "application/pdf" }],
    });
    (res.delivered ? sentTo : failed).push(addr);
  }
  logger.info({ event: "report.email_sent", tenantId, period, sent: sentTo.length, failed: failed.length });
  return { sentTo, failed };
}
