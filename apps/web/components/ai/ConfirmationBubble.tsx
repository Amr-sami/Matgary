"use client";

import { useEffect, useState } from "react";
import type { AiBlock, ConfirmationBlock } from "@matgary/api-client/endpoints/ai";
import { useDictionary } from "@/components/i18n/DictionaryProvider";
import { Button } from "@/components/ui/Button";
import { Loader2, ShieldCheck } from "@/lib/icons";
import { cn } from "@/lib/utils";
import { AiApiError, aiConfirm } from "@/lib/ai-chat/api";
import { confirmErrorKey, countdownParts, fill } from "@/lib/ai-chat/state";
import { Card } from "./primitives";

/**
 * F5 preview → execute. Approve POSTs only the signed token to
 * /api/ai/confirm (the server owns the action parameters); the returned
 * blocks are appended as a new assistant turn by the chat page. The
 * countdown is informational — the server enforces expiry too.
 * Mirrors apps/mobile/src/components/ai/ConfirmationBubble.tsx.
 */
export function ConfirmationBubble({
  block,
  conversationId,
  onResult,
}: {
  block: ConfirmationBlock;
  conversationId?: string;
  onResult: (blocks: AiBlock[] | null) => void;
}) {
  const dict = useDictionary();
  const t = dict.app.aiChat.confirm;
  const expiresAtMs = Date.parse(block.expiresAt);
  const [settled, setSettled] = useState<"confirmed" | "cancelled" | null>(null);
  const [pending, setPending] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(() => Math.max(0, Math.floor((expiresAtMs - Date.now()) / 1000)));

  useEffect(() => {
    if (settled) return;
    const id = setInterval(() => {
      setSecondsLeft(Math.max(0, Math.floor((expiresAtMs - Date.now()) / 1000)));
    }, 1000);
    return () => clearInterval(id);
  }, [expiresAtMs, settled]);
  const expired = !Number.isFinite(expiresAtMs) || secondsLeft <= 0;

  const approve = async () => {
    if (pending || settled) return;
    setPending(true);
    try {
      // Single-use HMAC token — never retried automatically.
      const res = await aiConfirm(block.token, conversationId);
      setSettled("confirmed");
      onResult(res.blocks);
    } catch (e) {
      const key = confirmErrorKey(e instanceof AiApiError ? e.code : null);
      setErrorText(key === "failed" ? dict.app.aiChat.errorFailed : t[key]);
      setSettled("confirmed");
      onResult(null);
    } finally {
      setPending(false);
    }
  };

  const cancel = () => {
    setSettled("cancelled");
    onResult(null);
  };

  const { m, s } = countdownParts(secondsLeft);
  return (
    <Card className={cn("border-accent/40", settled && "opacity-80")}>
      <div className="flex items-start gap-2">
        <ShieldCheck className="w-5 h-5 text-accent shrink-0 mt-0.5" />
        <div className="min-w-0 space-y-1">
          <p dir="auto" className="font-semibold">{block.title}</p>
          <p dir="auto" className="text-sm text-text-primary whitespace-pre-wrap">{block.summary}</p>
        </div>
      </div>
      {!settled && !expired ? (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={approve} disabled={pending} className="gap-2">
            {pending ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
            {block.actionLabel}
          </Button>
          <Button size="sm" variant="secondary" onClick={cancel} disabled={pending}>
            {dict.app.common.cancel}
          </Button>
        </div>
      ) : null}
      <p
        className={cn(
          "text-xs",
          settled === "confirmed" && !errorText ? "text-success" : expired && !settled ? "text-danger" : "text-text-secondary",
        )}
        aria-live="polite"
      >
        {settled === "cancelled"
          ? t.cancelled
          : settled === "confirmed"
            ? errorText
              ? null
              : t.sent
            : expired
              ? t.expired
              : <span className="tabular-nums">{fill(t.expiresIn, { m, s })}</span>}
      </p>
      {errorText ? <p role="alert" className="text-sm text-danger">{errorText}</p> : null}
    </Card>
  );
}
