/**
 * The 6-digit password-reset code email (in-app reset flow) and the
 * "your password was changed" notice sent after any successful reset.
 * Inline-styled tables so it renders the same in Gmail / Outlook / phones.
 */
import type { Locale } from "@/lib/i18n/config";

interface Built {
  subject: string;
  text: string;
  html: string;
}

const BRAND = "#1203E3";

function shell(dir: "rtl" | "ltr", inner: string): string {
  const font = dir === "rtl" ? "Tahoma,'Segoe UI',Arial,sans-serif" : "-apple-system,'Segoe UI',Arial,sans-serif";
  return `<!doctype html><html dir="${dir}"><body style="margin:0;padding:0;background:#F4F4F7">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F4F7;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#FFFFFF;border-radius:16px;font-family:${font};color:#1A1A1A;text-align:${dir === "rtl" ? "right" : "left"}" dir="${dir}">
<tr><td style="padding:28px 28px 0"><p style="margin:0;font-size:24px;font-weight:800;color:${BRAND}">${dir === "rtl" ? "ستورو" : "TheStoro"}</p></td></tr>
${inner}
</table></td></tr></table></body></html>`;
}

/** The code is shown with spaces for readability; it is entered without them. */
function codeBox(code: string): string {
  return `<div dir="ltr" style="margin:8px 0;background:#EEF0FF;border-radius:12px;padding:18px 0;text-align:center;font-family:'SF Mono',Menlo,Consolas,monospace;font-size:34px;font-weight:800;letter-spacing:10px;color:${BRAND}">${code}</div>`;
}

export function buildResetCodeEmail(locale: Locale, code: string, ttlMinutes: number): Built {
  if (locale === "en") {
    return {
      subject: `${code} is your TheStoro password reset code`,
      text: `Your password reset code is: ${code}\n\nIt expires in ${ttlMinutes} minutes. Enter it in the app to choose a new password.\n\nIf you didn't ask for this, ignore this email — your password stays the same. Never share this code with anyone, including TheStoro staff.`,
      html: shell(
        "ltr",
        `<tr><td style="padding:20px 28px 0"><p style="margin:0 0 6px;font-size:20px;font-weight:800">Your password reset code</p>
<p style="margin:0;font-size:15px;color:#333;line-height:1.7">Enter this code in the app to choose a new password.</p></td></tr>
<tr><td style="padding:16px 28px 0">${codeBox(code)}</td></tr>
<tr><td style="padding:12px 28px 28px"><p style="margin:0;font-size:13px;color:#6B6B6B;line-height:1.7">Expires in ${ttlMinutes} minutes. If you didn't ask for this, ignore this email — your password stays the same. <b>Never share this code with anyone</b>, including TheStoro staff.</p></td></tr>`,
      ),
    };
  }
  return {
    subject: `${code} هو كود استعادة كلمة المرور في ستورو`,
    text: `كود استعادة كلمة المرور: ${code}\n\nالكود صالح لمدة ${ttlMinutes} دقائق. اكتبه في الأبليكيشن عشان تختار كلمة مرور جديدة.\n\nلو مش إنت اللي طلبت ده، تجاهل الرسالة وكلمة المرور هتفضل زي ما هي. ما تديش الكود لأي حد، حتى لو قال إنه من ستورو.`,
    html: shell(
      "rtl",
      `<tr><td style="padding:20px 28px 0"><p style="margin:0 0 6px;font-size:20px;font-weight:800">كود استعادة كلمة المرور</p>
<p style="margin:0;font-size:15px;color:#333;line-height:1.8">اكتب الكود ده في الأبليكيشن عشان تختار كلمة مرور جديدة.</p></td></tr>
<tr><td style="padding:16px 28px 0">${codeBox(code)}</td></tr>
<tr><td style="padding:12px 28px 28px"><p style="margin:0;font-size:13px;color:#6B6B6B;line-height:1.8">الكود صالح لمدة ${ttlMinutes} دقائق. لو مش إنت اللي طلبت ده، تجاهل الرسالة وكلمة المرور هتفضل زي ما هي. <b>ما تديش الكود لأي حد</b>، حتى لو قال إنه من ستورو.</p></td></tr>`,
    ),
  };
}

export function buildPasswordChangedEmail(locale: Locale): Built {
  const when = new Date().toLocaleString(locale === "en" ? "en-GB" : "ar-EG", {
    timeZone: "Africa/Cairo",
    dateStyle: "medium",
    timeStyle: "short",
  });
  if (locale === "en") {
    return {
      subject: "Your TheStoro password was changed",
      text: `Your TheStoro password was changed on ${when} (Cairo time). Every other device was signed out.\n\nIf this wasn't you, reset your password right away from the app ("Forgot password") and reply to this email.`,
      html: shell(
        "ltr",
        `<tr><td style="padding:20px 28px 28px"><p style="margin:0 0 8px;font-size:20px;font-weight:800">Your password was changed</p>
<p style="margin:0;font-size:15px;color:#333;line-height:1.7">Your password was changed on <b>${when}</b> (Cairo time). Every other device was signed out.</p>
<p style="margin:14px 0 0;font-size:14px;color:#6B6B6B;line-height:1.7">If this wasn't you, reset your password right away from the app ("Forgot password") and reply to this email.</p></td></tr>`,
      ),
    };
  }
  return {
    subject: "تم تغيير كلمة المرور في ستورو",
    text: `كلمة المرور بتاعتك اتغيّرت يوم ${when} (بتوقيت القاهرة)، واتعمل تسجيل خروج من كل الأجهزة التانية.\n\nلو مش إنت اللي غيّرتها، غيّرها فوراً من الأبليكيشن («نسيت كلمة المرور») ورد على الإيميل ده.`,
    html: shell(
      "rtl",
      `<tr><td style="padding:20px 28px 28px"><p style="margin:0 0 8px;font-size:20px;font-weight:800">تم تغيير كلمة المرور</p>
<p style="margin:0;font-size:15px;color:#333;line-height:1.8">كلمة المرور بتاعتك اتغيّرت يوم <b>${when}</b> (بتوقيت القاهرة)، واتعمل تسجيل خروج من كل الأجهزة التانية.</p>
<p style="margin:14px 0 0;font-size:14px;color:#6B6B6B;line-height:1.8">لو مش إنت اللي غيّرتها، غيّرها فوراً من الأبليكيشن («نسيت كلمة المرور») ورد على الإيميل ده.</p></td></tr>`,
    ),
  };
}
