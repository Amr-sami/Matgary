import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { resolveSessionFromCookies } from "@/lib/admin/session";
import { adminMfaStrings } from "@/lib/admin/mfa-strings";
import { defaultLocale, isLocale } from "@/lib/i18n/config";
import { LangSwitcher } from "@/components/i18n/LangSwitcher";
import { MfaEnrollForm } from "./MfaEnrollForm";

export const dynamic = "force-dynamic";

// SEC-22 — mandatory authenticator enrolment. Every admin page redirects
// here until the session has proved a TOTP code. Rendered without the admin
// shell so there is no navigation escape, like the forced password rotation.
export default async function AdminMfaPage() {
  const session = await resolveSessionFromCookies();
  if (!session) redirect("/admin/login");
  if (session.mfaVerified) {
    redirect(session.mustRotate ? "/admin/account/password?required=1" : "/admin");
  }

  const hdrs = await headers();
  const rawLocale = hdrs.get("x-locale");
  const locale = rawLocale && isLocale(rawLocale) ? rawLocale : defaultLocale;
  const t = adminMfaStrings(locale).mfa;

  return (
    <div className="min-h-screen bg-bg-main flex items-center justify-center p-4 relative">
      <div className="absolute top-3 end-3">
        <LangSwitcher variant="compact" cookieOnly />
      </div>
      <div className="w-full max-w-md bg-bg-card border border-border rounded-2xl p-6 shadow-sm">
        <div className="text-center mb-5">
          <p className="text-[11px] uppercase tracking-wider text-text-secondary">{t.eyebrow}</p>
          <h1 className="text-xl font-bold text-text-primary mt-1">{t.title}</h1>
          <p className="text-xs text-text-secondary mt-2">
            {session.mfaEnrolled ? t.enrolledIntro : t.intro}
          </p>
        </div>
        <MfaEnrollForm enrolled={session.mfaEnrolled} />
      </div>
    </div>
  );
}
