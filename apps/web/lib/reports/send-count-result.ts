import { eq } from "drizzle-orm";
import { tenantPdfLogo } from "@/lib/pdfLogo";

import { withTenant } from "@/lib/db";
import { tenants } from "@/lib/db/schema";
import { logger } from "@/lib/logger";
import { sendMail } from "@/lib/mailer";
import { generateInventoryCountPdf, inventoryCountPdfFilename } from "@/lib/pdfInventoryCount";
import { getCountReport } from "@/lib/repo/inventory-counts";
import { FULL_VISIBILITY, redactCountReport } from "@/lib/finance/visibility";
import { storeEmailAudience } from "./send-report";

/**
 * "The stock count is done" email to the owner and admins, with the full
 * count report PDF attached (the same PDF the app downloads). Called after a
 * count is confirmed; never throws — a mail failure must not undo a count.
 */
export async function sendCountResultEmail(
  tenantId: string,
  countId: string,
  opts: { to?: string[] } = {},
): Promise<void> {
  try {
    // SEC-09: the value impact is cost-based (delta × cost price), so only
    // view_cost holders get it. An explicit `to` list is treated as
    // cost-blind (secure default).
    const audience = opts.to
      ? opts.to.map((email) => ({ email, seesCost: false }))
      : await storeEmailAudience(tenantId);
    if (audience.length === 0) return;
    const fullReport = await getCountReport(tenantId, countId);
    if (!fullReport) return;
    for (const seesCost of [true, false]) {
      const to = audience.filter((a) => a.seesCost === seesCost).map((a) => a.email);
      if (to.length === 0) continue;
      const report = seesCost
        ? fullReport
        : redactCountReport(fullReport, { ...FULL_VISIBILITY, cost: false, unitProfit: false });
      const [tenant] = await withTenant(tenantId, (tx) =>
        tx
          .select({ name: tenants.name, currency: tenants.currency })
          .from(tenants)
          .where(eq(tenants.id, tenantId))
          .limit(1),
      );
      const shopName = tenant?.name ?? "Storo";
      const currency = tenant?.currency ?? "EGP";
      const filename = inventoryCountPdfFilename(report);
      const pdf = await generateInventoryCountPdf({
        report,
        shopName,
        currency,
        filename,
        locale: "ar",
        logo: await tenantPdfLogo(tenantId),
      });

      const h = report.header;
      const s = report.summary;
      const when = h.confirmedAt
        ? new Date(h.confirmedAt).toLocaleString("ar-EG", { timeZone: "Africa/Cairo", dateStyle: "medium", timeStyle: "short" })
        : "";
      const money = (n: number) => `${Math.round(n).toLocaleString("en-US")} ${currency === "EGP" ? "ج" : currency}`;
      const impact = s.financialImpact == null ? "—" : money(s.financialImpact);
      const rows: Array<[string, string]> = [
        ["الجرد", `${h.ref} · ${h.scopeLabel}`],
        ["تم بواسطة", h.confirmedByName ?? h.createdByName ?? "—"],
        ["الوقت", when],
        ["الأصناف", String(s.linesTotal)],
        ["مظبوط", String(s.linesMatched)],
        ["ناقص", String(s.linesShortage)],
        ["زيادة", String(s.linesOverage)],
        ["قيمة الفرق", impact],
      ];
      const subject = `تم الجرد · ${shopName} · ${h.ref}`;
      const text = [`تم إتمام الجرد في ${shopName}.`, "", ...rows.map(([k, v]) => `${k}: ${v}`), "", "تقرير الجرد كامل في ملف الـ PDF المرفق."].join("\n");
      const html = `<!doctype html><html lang="ar" dir="rtl"><body style="margin:0;padding:24px;font-family:Tahoma,Arial,sans-serif;color:#1A1A1A;text-align:right" dir="rtl">
  <div style="max-width:520px">
  <p style="font-size:22px;font-weight:800;color:#1203E3;margin:0 0 16px">ستورو</p>
  <p style="font-size:18px;font-weight:800;margin:0 0 16px">تم إتمام الجرد في ${shopName}</p>
  <table role="presentation" cellpadding="0" cellspacing="0" style="font-size:15px;line-height:2">
  ${rows.map(([k, v]) => `<tr><td style="color:#6B6B6B;padding-left:16px">${k}</td><td style="font-weight:800">${v}</td></tr>`).join("")}
  </table>
  <p style="font-size:14px;color:#6B6B6B;margin:16px 0 0">تقرير الجرد كامل في ملف الـ PDF المرفق.</p>
  </div></body></html>`;

      for (const addr of to) {
        await sendMail({
          to: addr,
          subject,
          text,
          html,
          attachments: [{ filename, content: pdf, contentType: "application/pdf" }],
        });
      }
    }
  } catch (err) {
    logger.error({
      event: "inventory_count.result_email_failed",
      tenantId,
      countId,
      reason: err instanceof Error ? err.message : String(err),
    });
  }
}
