"use client";

import { digitCodeTyping } from "@/lib/forms/codes";
import { useState } from "react";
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
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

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
          : t.genericError;

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/auth/mfa/start", { method: "POST" });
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
        if (j.error === "NO_PENDING_ENROLLMENT") setPreview(null);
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
        <button
          type="button"
          onClick={start}
          disabled={busy}
          className="w-full h-10 rounded-lg bg-accent text-white text-sm font-semibold hover:bg-accent/90 disabled:opacity-50"
        >
          {t.start}
        </button>
      ) : (
        <form onSubmit={confirm} className="space-y-3">
          <div>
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
