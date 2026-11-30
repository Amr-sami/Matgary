import { and, eq } from "drizzle-orm";

import { withTenant } from "@/lib/db";
import { tenantMembers, tenants, users } from "@/lib/db/schema";
import { getDictionary } from "@/lib/i18n/get-dictionary";
import { sendMail, type MailerSendResult } from "@/lib/mailer";
import { createPayLink } from "@/lib/billing/pay-links";

/**
 * The renewal email: a fresh pay link (lib/billing/pay-links.ts) to the
 * store owner, in their language. Sent by the daily reminder job and by the
 * "send now" admin/dev path.
 */

export type ReminderKind =
  | { kind: "before"; days: number; trial: boolean }
  | { kind: "lastDay"; trial: boolean }
  | { kind: "ended" }
  | { kind: "now" };

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export async function sendPayLinkEmail(
  tenantId: string,
  reminder: ReminderKind,
  /** The plan the owner picked in the app — pre-selected on the pay page. */
  opts: { plan?: string } = {},
): Promise<MailerSendResult & { to: string | null; url: string | null }> {
  const owner = await withTenant(tenantId, async (tx) => {
    const [row] = await tx
      .select({
        email: users.email,
        name: users.name,
        locale: users.locale,
        displayName: tenantMembers.displayName,
        storeName: tenants.name,
      })
      .from(tenantMembers)
      .innerJoin(users, eq(users.id, tenantMembers.userId))
      .innerJoin(tenants, eq(tenants.id, tenantMembers.tenantId))
      .where(and(eq(tenantMembers.tenantId, tenantId), eq(tenantMembers.role, "owner")))
      .limit(1);
    return row;
  });
  if (!owner?.email) return { delivered: false, reason: "send_failed", error: "no owner email", to: null, url: null };

  const locale = owner.locale === "en" ? "en" : "ar";
  const t = (await getDictionary(locale)).payLink.email;
  const reason = reminder.kind === "before" ? `before_${reminder.days}` : reminder.kind;
  const link = await createPayLink(tenantId, reason);
  const plan = opts.plan && /^[a-z0-9]{1,12}$/.test(opts.plan) ? opts.plan : null;
  const url = plan ? `${link.url}?plan=${plan}` : link.url;
  const expiresAt = link.expiresAt;
  const planName = plan ? ((await getDictionary(locale)).pricing.period.names as Record<string, string>)[plan] : null;

  const daysText = (n: number) =>
    n === 1 ? t.dayOne : n === 2 ? t.dayTwo : n <= 10 ? t.daysFew.replace("{n}", String(n)) : t.daysMany.replace("{n}", String(n));
  const store = owner.storeName;
  const name = owner.displayName || owner.name || store;

  let subject: string;
  let lead: string;
  switch (reminder.kind) {
    case "before":
      subject = t.subjectTrial.replace("{days}", daysText(reminder.days));
      lead = (reminder.trial ? t.bodyTrial : t.bodyPlan).replace("{store}", store).replace("{days}", daysText(reminder.days));
      break;
    case "lastDay":
      subject = t.subjectLastDay;
      lead = t.bodyLastDay.replace("{store}", store);
      break;
    case "ended":
      subject = t.subjectEnded;
      lead = t.bodyEnded.replace("{store}", store);
      break;
    default:
      subject = t.subjectNow;
      lead = planName
        ? t.bodyPicked.replace("{plan}", planName).replace("{store}", store)
        : t.bodyNow.replace("{store}", store);
  }
  // A unique subject (store + send time): Gmail threads same-subject mails,
  // and an older, dead link inside the thread is the one people tap.
  const stamp = new Date().toLocaleString(locale === "ar" ? "ar-EG" : "en-GB", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Africa/Cairo",
  });
  subject = `${subject} · ${store} · ${stamp}`;
  const until = expiresAt.toLocaleDateString(locale === "ar" ? "ar-EG" : "en-GB", { day: "numeric", month: "long" });
  const expires = t.expires.replace("{date}", until);
  const hello = t.hello.replace("{name}", name);

  // Picked in the app → the button names that plan and the page opens on it.
  const cta = planName ? t.ctaPicked.replace("{plan}", planName) : t.cta;
  const plansLine = planName ? "" : t.plans;
  const text = [hello, "", lead, "", ...(plansLine ? [plansLine, ""] : []), `${cta}: ${url}`, "", t.payWith, expires, "", t.ignore].join("\n");

  const dir = locale === "ar" ? "rtl" : "ltr";
  const align = locale === "ar" ? "right" : "left";
  const html = `<!doctype html>
<html lang="${locale}" dir="${dir}"><body style="margin:0;padding:0;background:#ffffff">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;font-family:Tahoma,Arial,sans-serif;color:#1A1A1A;text-align:${align}" dir="${dir}">
<tr><td style="font-size:26px;font-weight:900;color:#1203E3;padding-bottom:24px">${locale === "ar" ? "ستورو" : "Storo"}</td></tr>
<tr><td style="font-size:16px;padding-bottom:8px">${esc(hello)}</td></tr>
<tr><td style="font-size:22px;font-weight:800;line-height:1.5;padding-bottom:14px">${esc(lead)}</td></tr>
${plansLine ? `<tr><td style="font-size:14px;color:#6B6B6B;line-height:1.7;padding-bottom:24px">${esc(plansLine)}</td></tr>` : ""}
<tr><td style="padding-bottom:24px"><a href="${esc(url)}" style="display:inline-block;background:#1203E3;color:#ffffff;text-decoration:none;font-weight:800;font-size:16px;padding:14px 28px;border-radius:6px">${esc(cta)}</a></td></tr>
<tr><td style="font-size:13px;color:#6B6B6B;line-height:1.8">${esc(t.payWith)}<br>${esc(expires)}</td></tr>
<tr><td style="font-size:12px;color:#9A958C;padding-top:28px;border-top:1px solid #E8E4DC">${esc(t.ignore)}</td></tr>
</table></td></tr></table></body></html>`;

  const res = await sendMail({ to: owner.email, subject, text, html });
  return { ...res, to: owner.email, url };
}
