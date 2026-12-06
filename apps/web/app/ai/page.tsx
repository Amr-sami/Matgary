"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import type { AiBlock } from "@matgary/api-client/endpoints/ai";
import { AppShell } from "@/components/layout/AppShell";
import { useDictionary } from "@/components/i18n/DictionaryProvider";
import { Button } from "@/components/ui/Button";
import { LoadingSpinner } from "@/components/ui/LoadingSpinner";
import { Block } from "@/components/ai/Block";
import { VoiceRecorder } from "@/components/ai/VoiceRecorder";
import { Loader2, Paperclip, Plus, RotateCcw, Send, ShieldCheck, Sparkle, X } from "@/lib/icons";
import { cn } from "@/lib/utils";
import { canUseAiAgent } from "@/lib/ai-chat/access";
import { AiApiError, aiChat, aiImportUpload } from "@/lib/ai-chat/api";
import {
  IMPORT_ACCEPT,
  MAX_MESSAGES,
  appendUnique,
  assistantFromResponse,
  bytesToBase64,
  chatErrorKey,
  checkImportFile,
  fill,
  isRetryable,
  lastUserIndex,
  loadHistory,
  loadOrCreateConversationId,
  makeUuid,
  rotateConversationId,
  saveHistory,
  chatStorageScope,
  toRequestMessages,
  uploadErrorKey,
  type AssistantMessage,
  type ChatErrorKey,
  type ChatMessage,
  type KeyValueStore,
  type UserMessage,
} from "@/lib/ai-chat/state";

/**
 * /ai — the AI assistant chat ("Ask Amr"), the web twin of the mobile
 * screen apps/mobile/src/app/(app)/ai-chat.tsx. Every turn goes through
 * POST /api/ai/chat (agent loop + render_* blocks); write actions come back
 * as confirmation blocks executed via /api/ai/confirm.
 */

const SUGGESTION_KEYS = ["topBrand", "revenueTrend", "slowStock", "topCustomers", "profit", "online"] as const;

const noopSubscribe = () => () => {};

function browserStore(): KeyValueStore | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

export default function AiChatPage() {
  const dict = useDictionary();
  const t = dict.app.aiChat;
  const { data: session, status } = useSession();
  const user = session?.user;
  const allowed = canUseAiAgent(user ? { role: user.role, permissions: user.permissions } : null);

  // No consent screen on the web: the App Store rule (5.1.2(i)) that needs it
  // applies to the iOS app, which keeps its own consent step. The chat reads
  // localStorage (history, conversation id), so it renders only once mounted
  // on the client — false during SSR / hydration.
  const mounted = useSyncExternalStore(noopSubscribe, () => true, () => false);

  let body: React.ReactNode;
  if (status === "loading" || (allowed && !mounted)) {
    body = (
      <div className="flex justify-center py-16">
        <LoadingSpinner />
      </div>
    );
  } else if (!allowed) {
    body = (
      <div className="max-w-md mx-auto bg-white rounded-xl border border-border shadow-sm p-6 text-center space-y-3">
        <ShieldCheck className="w-9 h-9 mx-auto text-text-secondary" />
        <h2 className="text-lg font-semibold">{t.notAllowed.title}</h2>
        <p className="text-sm text-text-secondary">{t.notAllowed.body}</p>
        <Link href="/" className="inline-block text-sm font-medium text-accent hover:underline">
          {t.notAllowed.back}
        </Link>
      </div>
    );
  } else {
    // Keyed by tenant + user (SEC-26): history + conversation id belong to
    // one account on one store, so a shared browser never shows user A's
    // thread to user B of the same store. They load once, lazily, on the
    // client (this branch never renders on the server).
    const scope = chatStorageScope(user?.tenantId ?? null, user?.id ?? null);
    body = <AiChat key={scope ?? "none"} tenantId={scope} />;
  }

  return <AppShell title={t.entryTitle}>{body}</AppShell>;
}

/* ─────────────────────────────── chat ─────────────────────────────── */

type ErrorState = { message: string; retry: boolean };

function AiChat({ tenantId }: { tenantId: string | null }) {
  const dict = useDictionary();
  const t = dict.app.aiChat;

  const [messages, setMessages] = useState<ChatMessage[]>(() => loadHistory(browserStore(), tenantId));
  const [conversationId, setConversationId] = useState<string>(() =>
    loadOrCreateConversationId(browserStore(), tenantId),
  );
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<ErrorState | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);

  // Latest thread for callbacks; also assigned eagerly wherever we compute `next`.
  const messagesRef = useRef(messages);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);
  const pendingRef = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    saveHistory(browserStore(), tenantId, messages);
  }, [tenantId, messages]);

  useEffect(() => {
    if (messages.length === 0 && !pending) return;
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, pending]);

  const errorText = useCallback((key: ChatErrorKey) => t[key], [t]);

  /** Run one agent turn over `history` (whose last item is the user turn). */
  const runTurn = useCallback(
    async (history: ChatMessage[]) => {
      if (pendingRef.current) return;
      pendingRef.current = true;
      setPending(true);
      setError(null);
      try {
        // No automatic retry: the chat route is not idempotent.
        const res = await aiChat({ messages: toRequestMessages(history), conversationId: conversationId || undefined });
        setMessages((prev) => appendUnique(prev, assistantFromResponse(res, makeUuid())).slice(-MAX_MESSAGES));
      } catch (e) {
        const key = chatErrorKey(e instanceof AiApiError ? e.code : null, e instanceof AiApiError ? e.kind : null);
        setError({ message: errorText(key), retry: isRetryable(key) });
      } finally {
        pendingRef.current = false;
        setPending(false);
      }
    },
    [conversationId, errorText],
  );

  const send = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || pendingRef.current || uploading) return;
      const userMsg: UserMessage = { id: makeUuid(), role: "user", content: trimmed };
      const next = appendUnique(messagesRef.current, userMsg).slice(-MAX_MESSAGES);
      messagesRef.current = next;
      setMessages(next);
      setDraft("");
      setVoiceError(null);
      void runTurn(next);
    },
    [runTurn, uploading],
  );

  const retry = useCallback(() => {
    const all = messagesRef.current;
    const i = lastUserIndex(all);
    if (i < 0) return;
    // Re-send up to (and including) the last user turn.
    void runTurn(all.slice(0, i + 1));
  }, [runTurn]);

  const newChat = () => {
    const store = browserStore();
    messagesRef.current = [];
    setMessages([]);
    saveHistory(store, tenantId, []);
    setConversationId(rotateConversationId(store, tenantId));
    setError(null);
    setVoiceError(null);
    setDraft("");
  };

  const onConfirmResult = useCallback((blocks: AiBlock[] | null, locale: AssistantMessage["locale"]) => {
    if (!blocks || blocks.length === 0) return;
    setMessages((prev) =>
      appendUnique(prev, { id: makeUuid(), role: "assistant" as const, blocks, locale }).slice(-MAX_MESSAGES),
    );
  }, []);

  const onPickFile = async (file: File) => {
    if (uploading || pendingRef.current) return;
    setError(null);
    const check = checkImportFile(file.name, file.size, file.type);
    if (!check.ok) {
      setError({ message: t.import[check.error === "disabled" ? "uploadFailed" : check.error], retry: false });
      return;
    }
    setUploading(true);
    try {
      const bodyBase64 = bytesToBase64(new Uint8Array(await file.arrayBuffer()));
      const res = await aiImportUpload({
        fileName: file.name,
        mimeType: check.mimeType,
        bodyBase64,
        conversationId: conversationId || undefined,
      });
      const userMsg: UserMessage = {
        id: makeUuid(),
        role: "user",
        content: fill(t.import.userTurn, { file: file.name, sessionId: res.sessionId }),
      };
      const next = appendUnique(messagesRef.current, userMsg).slice(-MAX_MESSAGES);
      messagesRef.current = next;
      setMessages(next);
      setUploading(false);
      void runTurn(next);
    } catch (e) {
      const key = uploadErrorKey(e instanceof AiApiError ? e.code : null);
      setError({ message: key === "disabled" ? t.errorDisabled : t.import[key], retry: false });
      setUploading(false);
    }
  };

  const busy = pending || uploading;
  const canSend = draft.trim().length > 0 && !busy;
  const lastIsUser = messages.length > 0 && messages[messages.length - 1]!.role === "user";

  return (
    <div className="max-w-3xl mx-auto flex flex-col min-h-[calc(100dvh-12rem)]">
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-3 mb-4">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkle className="w-5 h-5 text-accent shrink-0" weight="fill" />
          <h1 className="text-lg font-semibold truncate">{t.entryTitle}</h1>
        </div>
        <Button variant="secondary" size="sm" onClick={newChat} disabled={messages.length === 0 || busy} className="gap-1.5">
          <Plus className="w-4 h-4" />
          {t.newChat}
        </Button>
      </div>

      {/* Thread */}
      <div className="flex-1 space-y-4" aria-live="polite">
        {messages.length === 0 && !pending ? (
          <Greeting onPick={send} disabled={busy} />
        ) : (
          messages.map((m) =>
            m.role === "user" ? (
              <div key={m.id} className="flex justify-end">
                <div
                  dir="auto"
                  className="max-w-[82%] bg-accent text-white rounded-2xl rounded-ee-sm px-4 py-2.5 text-[15px] leading-relaxed whitespace-pre-wrap break-words"
                >
                  <span className="sr-only">{t.you}: </span>
                  {m.content}
                </div>
              </div>
            ) : (
              <div key={m.id} className="space-y-2">
                <span className="sr-only">{t.assistant}:</span>
                {m.blocks.map((b, i) => (
                  <Block
                    key={i}
                    block={b}
                    conversationId={conversationId}
                    busy={busy}
                    onFollowUp={send}
                    onConfirmResult={(blocks) => onConfirmResult(blocks, m.locale)}
                  />
                ))}
              </div>
            ),
          )
        )}

        {pending ? (
          <div className="flex items-center gap-2 text-sm text-text-secondary" role="status">
            <Loader2 className="w-4 h-4 animate-spin text-accent" />
            {t.thinking}
          </div>
        ) : null}

        {error ? (
          <div role="alert" className="flex items-start gap-3 rounded-xl border border-danger/20 bg-danger-light px-4 py-3">
            <p className="flex-1 text-sm text-danger">{error.message}</p>
            {error.retry && lastIsUser ? (
              <Button size="sm" variant="secondary" onClick={retry} disabled={busy} className="gap-1.5 shrink-0">
                <RotateCcw className="w-4 h-4" />
                {t.retry}
              </Button>
            ) : null}
            <button
              type="button"
              onClick={() => setError(null)}
              className="text-danger/70 hover:text-danger shrink-0 p-1 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              aria-label={t.dismiss}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        ) : null}
        <div ref={endRef} />
      </div>

      {/* Composer — sticks above the mobile bottom nav / page bottom. */}
      <div className="sticky bottom-[calc(5rem+env(safe-area-inset-bottom))] lg:bottom-4 mt-4 bg-bg-main pt-2">
        <div className="bg-white rounded-xl border border-border shadow-sm p-2 space-y-1.5">
          {uploading ? (
            <div className="flex items-center gap-2 px-2 text-xs text-text-secondary" role="status">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              {t.import.uploading}
            </div>
          ) : null}
          {voiceError ? (
            <div role="alert" className="flex items-center gap-2 px-2 text-xs text-danger">
              <span className="flex-1">{voiceError}</span>
              <button type="button" onClick={() => setVoiceError(null)} aria-label={t.dismiss} className="p-0.5">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : null}
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              send(draft);
            }}
          >
            <input
              ref={fileRef}
              type="file"
              accept={IMPORT_ACCEPT}
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void onPickFile(f);
              }}
            />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={busy}
              className="w-11 h-11 shrink-0 rounded-full border border-border bg-white flex items-center justify-center text-accent hover:bg-accent-light transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40 disabled:cursor-not-allowed"
              aria-label={t.import.chooseFile}
              title={t.import.chooseFile}
            >
              <Paperclip className="w-5 h-5" />
            </button>
            <textarea
              ref={inputRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send(draft);
                }
              }}
              rows={1}
              maxLength={2000}
              dir="auto"
              placeholder={t.inputPlaceholder}
              aria-label={t.inputPlaceholder}
              className="flex-1 min-h-11 max-h-36 resize-none rounded-lg bg-bg-main px-3 py-2.5 text-[15px] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent [field-sizing:content]"
            />
            <VoiceRecorder
              disabled={busy}
              onError={setVoiceError}
              onTranscript={(text) => {
                setDraft((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text));
                inputRef.current?.focus();
              }}
            />
            <button
              type="submit"
              disabled={!canSend}
              className={cn(
                "w-11 h-11 shrink-0 rounded-full bg-accent text-white flex items-center justify-center hover:bg-accent-hover transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2",
                "disabled:opacity-40 disabled:cursor-not-allowed",
              )}
              aria-label={t.send}
              title={t.send}
            >
              <Send className="w-5 h-5 rtl:-scale-x-100" weight="fill" />
            </button>
          </form>
        </div>
        <p className="text-[11px] text-text-secondary text-center pt-1.5 pb-1">{t.disclaimer}</p>
      </div>
    </div>
  );
}

function Greeting({ onPick, disabled }: { onPick: (text: string) => void; disabled: boolean }) {
  const t = useDictionary().app.aiChat;
  return (
    <div className="flex flex-col items-center text-center gap-2 pt-8 pb-4">
      <div className="w-14 h-14 rounded-full border border-border flex items-center justify-center mb-2">
        <Sparkle className="w-7 h-7 text-accent" weight="fill" />
      </div>
      <h2 className="text-xl font-bold">{t.greetingTitle}</h2>
      <p className="text-sm text-text-secondary max-w-sm mb-4">{t.greetingSub}</p>
      <div className="flex flex-wrap justify-center gap-2 max-w-xl">
        {SUGGESTION_KEYS.map((k) => (
          <button
            key={k}
            type="button"
            disabled={disabled}
            onClick={() => onPick(t.suggested[k])}
            className="px-4 py-2 rounded-full bg-white border border-border text-sm hover:border-accent hover:bg-accent-light transition-colors disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {t.suggested[k]}
          </button>
        ))}
      </div>
    </div>
  );
}
