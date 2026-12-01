/**
 * Welcome email, sent once right after an account is created (web signup and
 * the native app's /api/v1/auth/signup both go through createAccount).
 *
 * Plain inline-styled HTML (tables, no external images or fonts) so it renders
 * the same in Gmail, Outlook and phone mail apps. The store name is user input,
 * so it is HTML-escaped before it goes into the markup.
 */

import type { Locale } from "@/lib/i18n/config";
import { TRIAL_DAYS } from "@/lib/payments/plans";

interface Built {
  subject: string;
  text: string;
  html: string;
}

interface WelcomeInput {
  storeName: string;
  /** Public site, e.g. https://thestoro.com */
  appUrl: string;
}

const BRAND = "#1203E3";

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function shell(dir: "rtl" | "ltr", lang: string, inner: string): string {
  const font =
    dir === "rtl"
      ? "Tahoma,'Segoe UI',Arial,sans-serif"
      : "-apple-system,'Segoe UI',Arial,sans-serif";
  return `<!doctype html><html lang="${lang}" dir="${dir}"><body style="margin:0;padding:0;background:#F4F4F7">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F4F7;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#FFFFFF;border-radius:16px;font-family:${font};color:#1A1A1A;text-align:${dir === "rtl" ? "right" : "left"}" dir="${dir}">
<tr><td style="padding:28px 28px 0"><p style="margin:0;font-size:24px;font-weight:800;color:${BRAND}">${dir === "rtl" ? "ستورو" : "TheStoro"}</p></td></tr>
${inner}
</table>
</td></tr></table></body></html>`;
}

function step(n: number, title: string, body: string): string {
  return `<tr><td style="padding:0 0 14px"><table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr>
<td width="36" valign="top"><div style="width:28px;height:28px;border-radius:14px;background:${BRAND};color:#fff;font-size:14px;font-weight:800;line-height:28px;text-align:center">${n}</div></td>
<td valign="top" style="padding:0 10px"><p style="margin:0;font-size:15px;font-weight:800">${title}</p><p style="margin:2px 0 0;font-size:14px;color:#6B6B6B;line-height:1.6">${body}</p></td>
</tr></table></td></tr>`;
}

function arabic({ storeName, appUrl }: WelcomeInput): Built {
  const store = esc(storeName);
  const subject = `أهلاً بيك في ستورو — متجر ${storeName} جاهز يشتغل`;
  const steps = [
    ["ضيف منتجاتك", "صوّر الباركود أو اكتب الاسم والسعر، وفي دقايق المخزن كله يبقى قدامك."],
    ["اعمل أول بيعة", "الكاشير جاهز: اختار المنتجات، واطبع أو ابعت الفاتورة على واتساب."],
    ["ضيف فريقك", "كل موظف بحسابه وصلاحياته: كاشير، مشرف، أو مدير."],
  ] as const;
  const text = [
    `أهلاً بيك في ستورو!`,
    ``,
    `متجرك "${storeName}" اتعمل خلاص وجاهز يشتغل.`,
    `قدامك ${TRIAL_DAYS} يوم تجربة مجانية بكل المميزات، من غير ما تدفع حاجة.`,
    ``,
    `ابدأ بالـ 3 خطوات دول:`,
    ...steps.map(([t, b], i) => `${i + 1}. ${t}: ${b}`),
    ``,
    `ادخل على متجرك: ${appUrl}`,
    ``,
    `الباقات: باقة واحدة فيها كل المميزات، وبتختار المدة (شهر، 3، 6، سنة، سنتين، أو مدى الحياة). هنبعتلك تذكير قبل ما التجربة تخلص.`,
    `شوف الباقات والأسعار: ${appUrl}/billing`,
    ``,
    `ولو احتجت أي حاجة، رد على الإيميل ده وهنساعدك على طول.`,
    `فريق ستورو`,
  ].join("\n");
  const html = shell(
    "rtl",
    "ar",
    `<tr><td style="padding:20px 28px 4px">
<p style="margin:0 0 8px;font-size:22px;font-weight:800;line-height:1.5">أهلاً بيك في ستورو!</p>
<p style="margin:0;font-size:15px;line-height:1.8;color:#333">متجرك <b>${store}</b> اتعمل خلاص وجاهز يشتغل. من النهارده المبيعات والمخزن والفلوس والموظفين كلهم في مكان واحد، وعلى موبايلك.</p>
</td></tr>
<tr><td style="padding:16px 28px 4px"><div style="background:#EEF0FF;border-radius:12px;padding:14px 16px">
<p style="margin:0;font-size:15px;font-weight:800;color:${BRAND}">${TRIAL_DAYS} يوم تجربة مجانية بكل المميزات</p>
<p style="margin:4px 0 0;font-size:13px;color:#4A4A6A">من غير كارت ومن غير ما تدفع أي حاجة دلوقتي.</p>
</div></td></tr>
<tr><td style="padding:20px 28px 0"><p style="margin:0 0 14px;font-size:16px;font-weight:800">ابدأ بالـ 3 خطوات دول</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${steps.map(([t, b], i) => step(i + 1, t, b)).join("")}</table>
</td></tr>
<tr><td style="padding:8px 28px 24px" align="center">
<a href="${appUrl}" style="display:inline-block;background:${BRAND};color:#FFFFFF;font-size:16px;font-weight:800;text-decoration:none;padding:14px 32px;border-radius:12px">ادخل على متجرك</a>
</td></tr>
<tr><td style="padding:0 28px 24px"><div style="border:1px solid #E8E4DC;border-radius:12px;padding:16px">
<p style="margin:0;font-size:15px;font-weight:800">الباقات</p>
<p style="margin:6px 0 10px;font-size:14px;color:#4A4A4A;line-height:1.8">باقة واحدة فيها كل المميزات، وبتختار المدة اللي تناسبك: شهر، 3 شهور، 6 شهور، سنة، سنتين، أو مدى الحياة. كل ما المدة تطول السعر بيقل. قبل ما التجربة تخلص هنبعتلك تذكير على الإيميل.</p>
<a href="${appUrl}/billing" style="font-size:14px;font-weight:800;color:${BRAND};text-decoration:none">شوف الباقات والأسعار ←</a>
</div></td></tr>
<tr><td style="padding:0 28px 28px;border-top:1px solid #EEEEEE">
<p style="margin:18px 0 0;font-size:14px;color:#6B6B6B;line-height:1.7">لو احتجت أي حاجة، رد على الإيميل ده وهنساعدك على طول.<br>فريق ستورو</p>
</td></tr>`,
  );
  return { subject, text, html };
}

function english({ storeName, appUrl }: WelcomeInput): Built {
  const store = esc(storeName);
  const subject = `Welcome to TheStoro — ${storeName} is ready`;
  const steps = [
    ["Add your products", "Scan a barcode or type a name and price — your stock is set up in minutes."],
    ["Make your first sale", "The register is ready: pick products, then print or WhatsApp the receipt."],
    ["Invite your team", "Every staff member gets their own login and level: cashier, supervisor or admin."],
  ] as const;
  const text = [
    `Welcome to TheStoro!`,
    ``,
    `Your store "${storeName}" is set up and ready.`,
    `You have a ${TRIAL_DAYS}-day free trial with every feature — nothing to pay now.`,
    ``,
    `Start with these 3 steps:`,
    ...steps.map(([t, b], i) => `${i + 1}. ${t}: ${b}`),
    ``,
    `Open your store: ${appUrl}`,
    ``,
    `Plans: one plan with every feature — choose the period (1, 3, 6, 12, 24 months or lifetime). We'll email a reminder before your trial ends.`,
    `See plans and prices: ${appUrl}/billing`,
    ``,
    `Need a hand? Just reply to this email.`,
    `The TheStoro team`,
  ].join("\n");
  const html = shell(
    "ltr",
    "en",
    `<tr><td style="padding:20px 28px 4px">
<p style="margin:0 0 8px;font-size:22px;font-weight:800;line-height:1.4">Welcome to TheStoro!</p>
<p style="margin:0;font-size:15px;line-height:1.7;color:#333">Your store <b>${store}</b> is set up and ready. Sales, stock, money and staff — all in one place, right on your phone.</p>
</td></tr>
<tr><td style="padding:16px 28px 4px"><div style="background:#EEF0FF;border-radius:12px;padding:14px 16px">
<p style="margin:0;font-size:15px;font-weight:800;color:${BRAND}">${TRIAL_DAYS}-day free trial, every feature included</p>
<p style="margin:4px 0 0;font-size:13px;color:#4A4A6A">No card, nothing to pay now.</p>
</div></td></tr>
<tr><td style="padding:20px 28px 0"><p style="margin:0 0 14px;font-size:16px;font-weight:800">Start with these 3 steps</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${steps.map(([t, b], i) => step(i + 1, t, b)).join("")}</table>
</td></tr>
<tr><td style="padding:8px 28px 24px" align="center">
<a href="${appUrl}" style="display:inline-block;background:${BRAND};color:#FFFFFF;font-size:16px;font-weight:800;text-decoration:none;padding:14px 32px;border-radius:12px">Open your store</a>
</td></tr>
<tr><td style="padding:0 28px 24px"><div style="border:1px solid #E8E4DC;border-radius:12px;padding:16px">
<p style="margin:0;font-size:15px;font-weight:800">Plans</p>
<p style="margin:6px 0 10px;font-size:14px;color:#4A4A4A;line-height:1.7">One plan with every feature — you choose the period: 1, 3, 6, 12 or 24 months, or lifetime. The longer the period, the lower the price. We'll email you a reminder before your trial ends.</p>
<a href="${appUrl}/billing" style="font-size:14px;font-weight:800;color:${BRAND};text-decoration:none">See plans and prices →</a>
</div></td></tr>
<tr><td style="padding:0 28px 28px;border-top:1px solid #EEEEEE">
<p style="margin:18px 0 0;font-size:14px;color:#6B6B6B;line-height:1.7">Need a hand? Just reply to this email.<br>The TheStoro team</p>
</td></tr>`,
  );
  return { subject, text, html };
}

export function buildWelcomeEmail(locale: Locale, input: WelcomeInput): Built {
  return locale === "en" ? english(input) : arabic(input);
}
