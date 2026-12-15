"use client";

import { useState, useTransition } from "react";
import { useSession } from "next-auth/react";
import { KeyRound } from "@/lib/icons";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { useDictionary } from "@/components/i18n/DictionaryProvider";
import { apiErrorMessage } from "@/lib/forms/api-error";

export default function ChangePasswordPage() {
  const dict = useDictionary();
  const t = dict.app.changePassword;
  const { data: session, update } = useSession();
  const [isPending, startTransition] = useTransition();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const mustChange = !!session?.user?.mustChangePassword;

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // Duplicate-submit guard (Enter while the request is in flight).
    if (isPending) return;
    setError(null);
    if (next.length < 8) {
      setError(t.tooShort);
      return;
    }
    if (next !== confirm) {
      setError(t.mismatch);
      return;
    }
    startTransition(async () => {
      const res = await fetch("/api/account/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: current, newPassword: next }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        setError(apiErrorMessage(err, t.genericError));
        return;
      }
      setSuccess(true);
      // The change bumps token_version, so this browser's session is revoked
      // with it. Sign straight back in with the new password (the login
      // page's own credentials call) instead of dropping the employee on an
      // empty login form — field report 2026-12-15. A full navigation then
      // loads the dashboard with the wall lifted, nothing stale on screen.
      const identifier = session?.user?.email;
      let signedIn = false;
      if (identifier) {
        try {
          const { csrfToken } = (await (await fetch("/api/auth/csrf")).json()) as { csrfToken: string };
          await fetch("/api/auth/callback/credentials", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ csrfToken, email: identifier, password: next, callbackUrl: "/", json: "true" }).toString(),
          });
          const fresh = (await (await fetch("/api/auth/session", { cache: "no-store" })).json()) as {
            user?: { id?: string; mustChangePassword?: boolean };
          };
          signedIn = !!fresh?.user?.id && !fresh.user.mustChangePassword;
        } catch {
          signedIn = false;
        }
      }
      if (!signedIn) {
        try {
          await update?.();
        } catch {
          // ignore
        }
      }
      window.location.href = "/";
    });
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-bg-main px-4 py-10">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-sm border border-border p-8">
        <div className="text-center mb-6">
          <div className="w-12 h-12 rounded-full bg-accent-light text-accent mx-auto mb-3 flex items-center justify-center">
            <KeyRound className="w-6 h-6" />
          </div>
          <h1 className="text-2xl font-bold text-text-primary">{t.title}</h1>
          {mustChange && (
            <p className="text-sm text-text-secondary mt-1">
              {t.mustChange}
            </p>
          )}
        </div>

        <form onSubmit={submit} className="space-y-4">
          <Input
            type="password"
            label={t.current}
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            maxLength={128}
            required
            dir="ltr"
            autoComplete="current-password"
          />
          <Input
            type="password"
            label={t.new}
            value={next}
            onChange={(e) => setNext(e.target.value)}
            maxLength={128}
            required
            dir="ltr"
            autoComplete="new-password"
            placeholder={t.newPlaceholder}
          />
          <Input
            type="password"
            label={t.confirm}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            maxLength={128}
            required
            dir="ltr"
            autoComplete="new-password"
          />

          {error && <p className="text-sm text-danger">{error}</p>}
          {success && (
            <p className="text-sm text-success">{t.success}</p>
          )}

          <Button
            type="submit"
            className="w-full"
            loading={isPending}
            disabled={!current || !next || !confirm}
          >
            {t.submit}
          </Button>
        </form>
      </div>
    </div>
  );
}
