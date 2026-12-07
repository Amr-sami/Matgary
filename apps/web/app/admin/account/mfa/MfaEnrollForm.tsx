"use client";

import { digitCodeTyping } from "@/lib/forms/codes";
import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { useRouter } from "next/navigation";
import { useLocale } from "@/components/i18n/DictionaryProvider";
import { adminMfaStrings } from "@/lib/admin/mfa-strings";

// SEC-22 — two steps: stage a secret for this session, then prove a code.
// An admin who already has an authenticator but whose session is not
// verified (an old session from before enrolment was enforced) just signs
// in again; the login form asks for the code.
export function MfaEnrollForm({ enrolled }: { enrolled: boolean }) {
  const router = useRouter();
  const t = adminMfaStrings(useLocale()).mfa;
  const [preview, setPreview] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [code, setCode] = useState("");
  // M-7 — the one-time setup code a super admin issued for this account.
  const [enrollmentCode, setEnrollmentCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // QR of the otpauth:// URI, rendered in the browser (no third-party QR
  // service ever sees the secret). Without it the admin had to type the
  // secret by hand into the authenticator app.
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    if (!preview) return;
    let live = true;
    QRCode.toDataURL(preview.otpauthUri, { margin: 1, width: 220, errorCorrectionLevel: "M" })
      .then((url) => { if (live) setQr(url); })
      .catch(() => { if (live) setQr(null); });
    return () => { live = false; };
  }, [preview]);

  const signOut = async () => {
    await fetch("/api/admin/auth/logout", { method: "POST" }).catch(() => null);
    router.push("/admin/login");
    router.refresh();
  };

  const messageFor = (code?: string) =>
    code === "INVALID_TOTP"
      ? t.invalidCode
      : code === "NO_PENDING_ENROLLMENT"
        ? t.expired
        : code === "RATE_LIMITED"
          ? t.rateLimited
          : code === "INVALID_ENROLLMENT_CODE" || code === "ENROLLMENT_CODE_REQUIRED"
            ? t.invalidEnrollmentCode
            : code === "ENROLLMENT_CODE_EXPIRED"
              ? t.enrollmentCodeExpired
              : t.genericError;

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/auth/mfa/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enrollmentCode }),
      });
      const j = (await res.json().catch(() => ({}))) as {
        secret?: string;
        otpauthUri?: string;
        error?: string;
      };
      if (!res.ok || !j.secret || !j.otpauthUri) {
        setError(messageFor(j.error));
        return;
      }
      setPreview({ secret: j.secret, otpauthUri: j.otpauthUri });
    } finally {
      setBusy(false);
    }
  };

  const confirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/auth/mfa/enable", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const j = (await res.json().catch(() => ({}))) as { redirectTo?: string; error?: string };
      if (!res.ok) {
        setError(messageFor(j.error));
        if (j.error === "NO_PENDING_ENROLLMENT" || j.error === "ENROLLMENT_CODE_EXPIRED") setPreview(null);
        return;
      }
      router.push(j.redirectTo ?? "/admin");
      router.refresh();
    } finally {
      setBusy(false);
    }
  };

  if (enrolled) {
    return (
      <div className="space-y-3">
        <button
          type="button"
          onClick={signOut}
          className="w-full h-10 rounded-lg bg-accent text-white text-sm font-semibold hover:bg-accent/90"
        >
          {t.signOut}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {!preview ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy) void start();
          }}
          className="space-y-3"
        >
          <div>
            <label htmlFor="enrollmentCode" className="block text-xs font-medium text-text-secondary mb-1">
              {t.enrollmentCodeLabel}
            </label>
            <input
              id="enrollmentCode"
              type="text"
              dir="ltr"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              required
              maxLength={64}
              value={enrollmentCode}
              onChange={(e) => setEnrollmentCode(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-border bg-white text-sm font-mono focus:outline-none focus:ring-2 focus:ring-accent"
            />
            <p className="text-[11px] text-text-secondary mt-1">{t.enrollmentCodeHint}</p>
          </div>
          <button
            type="submit"
            disabled={busy || enrollmentCode.trim().length < 8}
            className="w-full h-10 rounded-lg bg-accent text-white text-sm font-semibold hover:bg-accent/90 disabled:opacity-50"
          >
            {t.start}
          </button>
        </form>
      ) : (
        <form onSubmit={confirm} className="space-y-3">
          <div>
            {qr ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={qr} alt="QR" width={220} height={220} className="mx-auto mb-3 rounded-lg border border-border bg-white" />
            ) : null}
            <p className="block text-xs font-medium text-text-secondary mb-1">{t.secretLabel}</p>
            <div className="font-mono text-center bg-bg-main rounded-lg p-3 select-all break-all" dir="ltr">
              {preview.secret.match(/.{1,4}/g)?.join(" ")}
            </div>
            <a
              href={preview.otpauthUri}
              className="block text-center text-accent underline text-xs mt-2"
              dir="ltr"
            >
              {t.linkLabel}
            </a>
          </div>
          <div>
            <label htmlFor="code" className="block text-xs font-medium text-text-secondary mb-1">
              {t.codeLabel}
            </label>
            <input
              id="code"
              type="text"
              dir="ltr"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              maxLength={6}
              pattern="[0-9]*"
              value={code}
              // Arabic-Indic / Persian digits folded, never deleted.
              onChange={(e) => setCode(digitCodeTyping(e.target.value, 6))}
              className="w-full px-3 py-2 rounded-lg border border-border bg-white text-sm focus:outline-none focus:ring-2 focus:ring-accent"
            />
          </div>
          <button
            type="submit"
            disabled={busy || code.trim().length < 6}
            className="w-full h-10 rounded-lg bg-accent text-white text-sm font-semibold hover:bg-accent/90 disabled:opacity-50"
          >
            {t.confirm}
          </button>
        </form>
      )}
      {error && (
        <p className="text-xs text-danger bg-danger-light rounded-md px-3 py-2">{error}</p>
      )}
      <button
        type="button"
        onClick={signOut}
        className="w-full text-xs text-text-secondary underline"
      >
        {t.signOut}
      </button>
    </div>
  );
}
