// SEC-22 — copy for the admin second-factor screens. Kept local to the admin
// surface (internal, two locales) instead of the shared @matgary/i18n
// catalogue; move it there when the catalogue is next revised.
import type { Locale } from "@/lib/i18n/config";

const STRINGS = {
  en: {
    login: {
      totpLabel: "Authenticator code",
      totpHint: "Enter the 6-digit code from your authenticator app.",
      totpInvalid: "Incorrect authenticator code.",
    },
    mfa: {
      eyebrow: "Required",
      title: "Set up two-factor authentication",
      intro:
        "Platform admin accounts must use an authenticator app. Enter the one-time setup code a super admin gave you, then add the key to your app and enter the code it shows.",
      enrollmentCodeLabel: "One-time setup code",
      enrollmentCodeHint: "Ask a super admin to issue it for your account. It is not your password.",
      invalidEnrollmentCode: "That setup code is not valid for this account, or it expired. Ask a super admin for a new one.",
      enrollmentCodeExpired: "The setup code was used or expired. Ask a super admin for a new one.",
      enrolledIntro:
        "This session was opened without your authenticator code. Sign out and sign in again with the code.",
      start: "Generate a key",
      secretLabel: "Setup key",
      linkLabel: "Open in authenticator app",
      codeLabel: "6-digit code",
      confirm: "Confirm and continue",
      invalidCode: "That code did not match. Try the current one.",
      expired: "The setup key expired. Generate a new one.",
      rateLimited: "Too many attempts. Try again in a few minutes.",
      genericError: "Something went wrong. Try again.",
      signOut: "Sign out",
    },
  },
  ar: {
    login: {
      totpLabel: "رمز تطبيق المصادقة",
      totpHint: "أدخل الرمز المكوّن من 6 أرقام من تطبيق المصادقة.",
      totpInvalid: "رمز المصادقة غير صحيح.",
    },
    mfa: {
      eyebrow: "مطلوب",
      title: "فعّل التحقق بخطوتين",
      intro:
        "حسابات مدير المنصة لازم تستخدم تطبيق مصادقة. أدخل رمز الإعداد اللي اداهولك مدير أعلى، وبعدين أضف المفتاح للتطبيق وأدخل الرمز اللي بيظهر.",
      enrollmentCodeLabel: "رمز الإعداد (مرة واحدة)",
      enrollmentCodeHint: "اطلبه من مدير أعلى لحسابك. ده مش كلمة السر.",
      invalidEnrollmentCode: "رمز الإعداد ده مش صالح للحساب ده أو انتهت صلاحيته. اطلب رمز جديد من مدير أعلى.",
      enrollmentCodeExpired: "رمز الإعداد اتستخدم أو انتهت صلاحيته. اطلب رمز جديد من مدير أعلى.",
      enrolledIntro: "الجلسة دي اتفتحت من غير رمز المصادقة. سجّل خروج وادخل تاني بالرمز.",
      start: "إنشاء مفتاح",
      secretLabel: "مفتاح الإعداد",
      linkLabel: "افتح في تطبيق المصادقة",
      codeLabel: "الرمز (6 أرقام)",
      confirm: "تأكيد والمتابعة",
      invalidCode: "الرمز غير مطابق. جرّب الرمز الحالي.",
      expired: "انتهت صلاحية المفتاح. أنشئ مفتاحًا جديدًا.",
      rateLimited: "محاولات كثيرة. حاول بعد دقائق.",
      genericError: "حصل خطأ. حاول مرة أخرى.",
      signOut: "تسجيل الخروج",
    },
  },
} as const;

/** M-7 — /admin/admins: issuing a one-time MFA setup code. */
const ISSUE_STRINGS = {
  en: {
    action: "MFA setup code",
    notEnrolledBadge: "No 2FA yet",
    title: "One-time MFA setup code",
    intro:
      "Give this code to {email} by a DIFFERENT channel than their password (a call, in person). It works once and expires at {time}. Issuing a new one cancels this one.",
    copy: "Copy",
    copied: "Copied",
    done: "Done",
    errors: {
      ALREADY_ENROLLED: "This admin already has an authenticator.",
      ADMIN_DISABLED: "This admin is disabled.",
      SELF_TARGET: "You cannot issue a code for yourself.",
    } as Record<string, string>,
  },
  ar: {
    action: "رمز إعداد التحقق",
    notEnrolledBadge: "بدون تحقق بخطوتين",
    title: "رمز إعداد التحقق بخطوتين (مرة واحدة)",
    intro:
      "ادّي الرمز ده لـ {email} بطريقة مختلفة عن كلمة السر (مكالمة أو وجهًا لوجه). بيشتغل مرة واحدة وبينتهي {time}. إصدار رمز جديد بيلغي ده.",
    copy: "نسخ",
    copied: "اتنسخ",
    done: "تم",
    errors: {
      ALREADY_ENROLLED: "المدير ده عنده تطبيق مصادقة بالفعل.",
      ADMIN_DISABLED: "المدير ده متوقف.",
      SELF_TARGET: "مينفعش تصدر رمز لنفسك.",
    } as Record<string, string>,
  },
} as const;

export function adminMfaIssueStrings(locale: Locale | null | undefined) {
  return ISSUE_STRINGS[locale === "en" ? "en" : "ar"];
}

export function adminMfaStrings(locale: Locale | null | undefined) {
  return STRINGS[locale === "en" ? "en" : "ar"];
}
