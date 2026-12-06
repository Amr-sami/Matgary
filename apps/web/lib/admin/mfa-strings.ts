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
        "Platform admin accounts must use an authenticator app. Add the key below to your app, then enter the code it shows.",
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
      intro: "حسابات مدير المنصة لازم تستخدم تطبيق مصادقة. أضف المفتاح التالي للتطبيق ثم أدخل الرمز اللي بيظهر.",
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

export function adminMfaStrings(locale: Locale | null | undefined) {
  return STRINGS[locale === "en" ? "en" : "ar"];
}
