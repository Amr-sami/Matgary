"use client";

import { useEffect, useRef, useState } from "react";
import { AlertCircle, CloudOff, CloudUpload, Loader2 } from "@/lib/icons";
import { useOffline } from "@/hooks/useOffline";
import { adoptLegacy, discard, retry } from "@/lib/offline/outbox";
import type { OutboxRow } from "@/lib/offline/outbox-core";
import { useLocale } from "@/components/i18n/DictionaryProvider";
import { cn } from "@/lib/utils";

// Offline sale queue — status pill + panel (SEC-07). Rendered by AppShell on
// every signed-in page (it used to live in the never-rendered Header, so no
// one ever saw a stuck or refused sale).
//
//   - Hidden when online and nothing is waiting.
//   - The signed-in user's own rows: status, the server's reason when one was
//     refused, and Retry / Discard (discard asks for confirmation).
//   - Sales queued before identity binding ("legacy", owner unknown) of this
//     store: shown with "Send under my account" / "Discard", both confirmed.
//   - Other accounts' unsent sales on this browser: a COUNT only, never their
//     content; they are sent when that account signs in here again.

const STR = {
  ar: {
    offline: "غير متصل",
    waiting: (n: number) => `${n} بانتظار المزامنة`,
    syncing: "جارٍ المزامنة",
    failed: (n: number) => `${n} تحتاج مراجعة`,
    others: (n: number) => `${n} لحساب آخر`,
    title: "مبيعات بانتظار الإرسال",
    connection: "الاتصال",
    online: "متصل",
    pending: "بانتظار",
    sending: "يُرسل الآن",
    refused: "رُفضت",
    attention: "تحتاج انتباه",
    retry: "أعد المحاولة",
    discard: "تجاهل",
    retryAll: "أعد المحاولة الآن",
    confirmDiscard:
      "سيتم حذف هذا البيع من هذا الجهاز ولن يُسجَّل على الخادم. لا يمكن التراجع. هل تريد المتابعة؟",
    legacyTitle: "مبيعات قديمة غير معروفة البائع",
    legacyHint: "سُجِّلت قبل التحديث بدون اسم البائع. أرسلها باسمك أو تجاهلها.",
    adopt: "أرسل باسمي",
    confirmAdopt: "سيُسجَّل هذا البيع على الخادم باسمك أنت. هل تريد المتابعة؟",
    othersHint: (n: number) =>
      `${n} من المبيعات تخص حساباً آخر على هذا الجهاز. ستُرسل عندما يسجّل ذلك الحساب الدخول هنا.`,
    offlineHint: "المبيعات تُحفظ على هذا الجهاز وتُرسل تلقائياً عند عودة الإنترنت.",
    lines: (n: number) => `${n} صنف`,
  },
  en: {
    offline: "Offline",
    waiting: (n: number) => `${n} waiting to sync`,
    syncing: "Syncing",
    failed: (n: number) => `${n} need review`,
    others: (n: number) => `${n} for another account`,
    title: "Sales waiting to be sent",
    connection: "Connection",
    online: "Online",
    pending: "Waiting",
    sending: "Sending",
    refused: "Refused",
    attention: "Needs attention",
    retry: "Retry",
    discard: "Discard",
    retryAll: "Retry now",
    confirmDiscard:
      "This sale will be deleted from this device and never recorded on the server. This cannot be undone. Continue?",
    legacyTitle: "Older sales with no recorded seller",
    legacyHint: "Queued before this update without the seller's name. Send them under your account or discard them.",
    adopt: "Send under my account",
    confirmAdopt: "This sale will be recorded on the server under YOUR name. Continue?",
    othersHint: (n: number) =>
      `${n} sale(s) belong to another account on this device. They will be sent when that account signs in here.`,
    offlineHint: "Sales are saved on this device and sent automatically when the internet is back.",
    lines: (n: number) => `${n} item(s)`,
  },
};

function invoiceOf(r: OutboxRow): string {
  const p = r.payload as { options?: { invoiceId?: unknown } } | null;
  const inv = p?.options?.invoiceId;
  return typeof inv === "string" ? inv : r.syncedInvoiceId ?? `#${r.id}`;
}

function lineCount(r: OutboxRow): number {
  const p = r.payload as { lines?: unknown[] } | null;
  return Array.isArray(p?.lines) ? p!.lines!.length : 0;
}

export function OfflineIndicator() {
  const locale = useLocale();
  const t = STR[locale === "en" ? "en" : "ar"];
  const { online, syncing, queue, queueDepth, failedCount, attentionCount, legacyCount, otherAccounts, sync, refresh } =
    useOffline();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  const needsReview = failedCount + attentionCount + legacyCount;
  if (online && queueDepth === 0 && needsReview === 0 && otherAccounts === 0 && !syncing) return null;

  const tone: "offline" | "syncing" | "failed" = needsReview > 0 ? "failed" : !online ? "offline" : "syncing";
  const palette = {
    offline: "bg-orange-100 text-orange-700 border-orange-200",
    syncing: "bg-blue-50 text-blue-700 border-blue-200",
    failed: "bg-danger-light text-danger border-danger/30",
  }[tone];
  const Icon = tone === "failed" ? AlertCircle : tone === "offline" ? CloudOff : syncing ? Loader2 : CloudUpload;
  const label =
    tone === "failed"
      ? t.failed(needsReview)
      : tone === "offline"
        ? queueDepth > 0
          ? `${t.offline} · ${t.waiting(queueDepth)}`
          : t.offline
        : queueDepth > 0
          ? t.waiting(queueDepth)
          : syncing
            ? t.syncing
            : t.others(otherAccounts);

  const act = async (id: number, fn: () => Promise<boolean>) => {
    setBusy(id);
    try {
      await fn();
    } finally {
      setBusy(null);
      await refresh();
    }
  };

  const unsent = queue.mine.filter((r) => r.status !== "synced");

  return (
    <div className="relative" ref={wrapRef} data-testid="offline-queue">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={cn(
          "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium shadow-sm transition-colors",
          palette,
        )}
        aria-expanded={open}
      >
        <Icon className={cn("w-3.5 h-3.5", syncing && tone === "syncing" && "animate-spin")} />
        <span>{label}</span>
      </button>

      {open && (
        <div className="absolute end-0 top-full mt-2 w-[320px] max-w-[calc(100vw-2rem)] max-h-[70vh] overflow-y-auto bg-white rounded-xl border border-border shadow-lg z-50">
          <div className="px-4 py-3 border-b border-border flex items-center justify-between text-xs">
            <span className="font-semibold text-text-primary">{t.title}</span>
            <span className={online ? "text-success font-medium" : "text-orange-600 font-medium"}>
              {online ? t.online : t.offline}
            </span>
          </div>

          {unsent.length > 0 && (
            <ul className="divide-y divide-border">
              {unsent.map((r) => {
                const state =
                  r.status === "failed"
                    ? t.refused
                    : r.status === "syncing"
                      ? t.sending
                      : r.attention
                        ? t.attention
                        : t.pending;
                const canAct = r.status === "failed" || r.status === "pending";
                return (
                  <li key={r.id} className="px-4 py-2.5 text-xs space-y-1" data-testid="offline-queue-row">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium tabular-nums" dir="ltr">{invoiceOf(r)}</span>
                      <span className={r.status === "failed" || r.attention ? "text-danger" : "text-text-secondary"}>
                        {state}
                      </span>
                    </div>
                    <div className="text-text-secondary">
                      {new Date(r.createdAt).toLocaleString(locale === "en" ? "en-GB" : "ar-EG")} · {t.lines(lineCount(r))}
                    </div>
                    {r.lastError && (r.status === "failed" || r.attention) && (
                      <p className="text-danger break-words" dir="auto">{r.lastError}</p>
                    )}
                    {canAct && r.id != null && (
                      <div className="flex gap-3 pt-1">
                        <button
                          type="button"
                          disabled={!online || busy === r.id}
                          onClick={() => void act(r.id!, () => retry(r.id!))}
                          className="text-accent hover:underline disabled:opacity-50"
                        >
                          {t.retry}
                        </button>
                        <button
                          type="button"
                          disabled={busy === r.id}
                          onClick={() => {
                            if (window.confirm(t.confirmDiscard)) void act(r.id!, () => discard(r.id!));
                          }}
                          className="text-danger hover:underline disabled:opacity-50"
                        >
                          {t.discard}
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {queue.legacy.length > 0 && (
            <div className="border-t border-border">
              <p className="px-4 pt-3 text-xs font-semibold text-text-primary">{t.legacyTitle}</p>
              <p className="px-4 pb-2 text-[11px] text-text-secondary">{t.legacyHint}</p>
              <ul className="divide-y divide-border">
                {queue.legacy.map((r) => (
                  <li key={r.id} className="px-4 py-2.5 text-xs space-y-1" data-testid="offline-queue-legacy">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium tabular-nums" dir="ltr">{invoiceOf(r)}</span>
                      <span className="text-text-secondary">{t.lines(lineCount(r))}</span>
                    </div>
                    <div className="flex gap-3 pt-1">
                      <button
                        type="button"
                        disabled={!online || busy === r.id}
                        onClick={() => {
                          if (window.confirm(t.confirmAdopt)) void act(r.id!, () => adoptLegacy(r.id!));
                        }}
                        className="text-accent hover:underline disabled:opacity-50"
                      >
                        {t.adopt}
                      </button>
                      <button
                        type="button"
                        disabled={busy === r.id}
                        onClick={() => {
                          if (window.confirm(t.confirmDiscard)) void act(r.id!, () => discard(r.id!));
                        }}
                        className="text-danger hover:underline disabled:opacity-50"
                      >
                        {t.discard}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {otherAccounts > 0 && (
            <p className="px-4 py-2.5 border-t border-border text-[11px] text-text-secondary" data-testid="offline-queue-others">
              {t.othersHint(otherAccounts)}
            </p>
          )}

          {online && (queueDepth > 0 || failedCount > 0) && (
            <button
              type="button"
              onClick={() => void sync()}
              disabled={syncing}
              className="w-full px-4 py-2.5 border-t border-border text-sm text-accent hover:bg-bg-main transition-colors disabled:opacity-60"
            >
              {t.retryAll}
            </button>
          )}
          {!online && (
            <p className="px-4 py-2.5 border-t border-border text-[11px] text-text-secondary leading-relaxed">{t.offlineHint}</p>
          )}
        </div>
      )}
    </div>
  );
}
