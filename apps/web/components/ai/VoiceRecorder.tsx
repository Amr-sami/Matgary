"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useDictionary, useLocale } from "@/components/i18n/DictionaryProvider";
import { Check, Loader2, Mic, X } from "@/lib/icons";
import { cn } from "@/lib/utils";
import { AiApiError, aiTranscribe } from "@/lib/ai-chat/api";
import {
  MAX_RECORDING_MS,
  MIN_RECORDING_MS,
  baseAudioMime,
  bytesToBase64,
  pickRecorderMime,
  voiceErrorKey,
} from "@/lib/ai-chat/state";

/**
 * Voice input for the AI composer — the web twin of mobile VoiceRecorder.
 * Tap the mic to start and tap Done to finish, or press and hold and let go.
 * The clip goes to /api/ai/transcribe and the transcript lands in the draft;
 * the user then edits / sends it like typed text (no business logic here).
 */
const HOLD_MS = 350;

type Phase = "idle" | "recording" | "transcribing";

const noopSubscribe = () => () => {};
const isRecordingSupported = () =>
  typeof window.MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

export function VoiceRecorder({
  disabled,
  onTranscript,
  onError,
}: {
  disabled?: boolean;
  onTranscript: (text: string) => void;
  /** Localized error (null clears). Rendered by the composer. */
  onError: (message: string | null) => void;
}) {
  const dict = useDictionary();
  const t = dict.app.aiChat.voice;
  const locale = useLocale();
  const [phase, setPhase] = useState<Phase>("idle");
  const [elapsed, setElapsed] = useState(0);
  const supported = useSyncExternalStore(noopSubscribe, isRecordingSupported, () => true);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const startedAtRef = useRef(0);
  const cancelledRef = useRef(false);
  const pressAtRef = useRef(0);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const capRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const releaseStream = useCallback(() => {
    if (tickRef.current) clearInterval(tickRef.current);
    if (capRef.current) clearTimeout(capRef.current);
    tickRef.current = null;
    capRef.current = null;
    streamRef.current?.getTracks().forEach((tr) => tr.stop());
    streamRef.current = null;
  }, []);

  useEffect(
    () => () => {
      cancelledRef.current = true;
      if (recorderRef.current?.state === "recording") recorderRef.current.stop();
      releaseStream();
    },
    [releaseStream],
  );

  const transcribe = useCallback(
    async (blob: Blob, mime: string, durationMs: number) => {
      setPhase("transcribing");
      try {
        const audioBase64 = bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
        const res = await aiTranscribe({
          audioBase64,
          mimeType: baseAudioMime(mime),
          durationMs,
          languageHint: locale === "en" ? "en" : "ar",
        });
        const text = res.text.trim();
        if (text) onTranscript(text);
        else onError(t.errorEmptyTranscript);
      } catch (e) {
        const key = voiceErrorKey(e instanceof AiApiError ? e.code : null, e instanceof AiApiError ? e.kind : null);
        onError(t[key]);
      } finally {
        setPhase("idle");
      }
    },
    [locale, onError, onTranscript, t],
  );

  const start = useCallback(async () => {
    if (phase !== "idle" || disabled) return;
    onError(null);
    if (!supported) {
      onError(t.unsupported);
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      const name = e instanceof DOMException ? e.name : "";
      onError(name === "NotAllowedError" || name === "SecurityError" || name === "NotFoundError" ? t.permissionDenied : t.errorGeneric);
      return;
    }
    const mime = pickRecorderMime((m) => MediaRecorder.isTypeSupported(m));
    let rec: MediaRecorder;
    try {
      rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    } catch {
      stream.getTracks().forEach((tr) => tr.stop());
      onError(t.unsupported);
      return;
    }
    streamRef.current = stream;
    recorderRef.current = rec;
    chunksRef.current = [];
    cancelledRef.current = false;
    rec.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunksRef.current.push(ev.data);
    };
    rec.onstop = () => {
      const durationMs = Date.now() - startedAtRef.current;
      const type = rec.mimeType || mime || "audio/webm";
      releaseStream();
      recorderRef.current = null;
      if (cancelledRef.current) {
        setPhase("idle");
        return;
      }
      if (durationMs < MIN_RECORDING_MS) {
        setPhase("idle");
        onError(t.errorAudioTooShort);
        return;
      }
      void transcribe(new Blob(chunksRef.current, { type }), type, durationMs);
    };
    startedAtRef.current = Date.now();
    setElapsed(0);
    rec.start();
    setPhase("recording");
    tickRef.current = setInterval(() => setElapsed(Date.now() - startedAtRef.current), 250);
    capRef.current = setTimeout(() => {
      if (recorderRef.current?.state === "recording") recorderRef.current.stop();
    }, MAX_RECORDING_MS);
  }, [disabled, onError, phase, releaseStream, supported, t, transcribe]);

  const finish = useCallback(() => {
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
  }, []);

  const cancel = useCallback(() => {
    cancelledRef.current = true;
    if (recorderRef.current?.state === "recording") recorderRef.current.stop();
    else releaseStream();
    setPhase("idle");
  }, [releaseStream]);

  if (phase === "recording") {
    const sec = Math.floor(elapsed / 1000);
    return (
      <div className="flex items-center gap-2 h-11 rounded-full border border-danger/30 bg-danger-light ps-3 pe-1" role="status">
        <span className="w-2 h-2 rounded-full bg-danger animate-pulse" aria-hidden />
        <span className="text-sm text-danger tabular-nums whitespace-nowrap">
          {t.recording} <span dir="ltr">{`${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`}</span>
        </span>
        <button
          type="button"
          onClick={cancel}
          className="w-9 h-9 rounded-full flex items-center justify-center text-text-secondary hover:bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          aria-label={t.cancel}
          title={t.cancel}
        >
          <X className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={finish}
          className="w-9 h-9 rounded-full flex items-center justify-center bg-accent text-white hover:bg-accent-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          aria-label={t.stop}
          title={t.stop}
        >
          <Check className="w-4 h-4" />
        </button>
      </div>
    );
  }

  if (phase === "transcribing") {
    return (
      <div className="flex items-center gap-2 h-11 px-3 text-sm text-text-secondary" role="status">
        <Loader2 className="w-4 h-4 animate-spin" />
        <span className="whitespace-nowrap">{t.transcribing}</span>
      </div>
    );
  }

  return (
    <button
      type="button"
      disabled={disabled}
      // Tap = start (finish with Done); press-and-hold = record until release.
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        pressAtRef.current = Date.now();
        // The button unmounts once recording starts, so listen on window.
        window.addEventListener(
          "pointerup",
          () => {
            if (pressAtRef.current && Date.now() - pressAtRef.current >= HOLD_MS) finish();
            pressAtRef.current = 0;
          },
          { once: true },
        );
        void start();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          void start();
        }
      }}
      className={cn(
        "w-11 h-11 shrink-0 rounded-full border border-border bg-white flex items-center justify-center text-accent hover:bg-accent-light transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40 disabled:cursor-not-allowed",
      )}
      aria-label={t.micLabel}
      title={`${t.micLabel} — ${t.tip}`}
    >
      <Mic className="w-5 h-5" />
    </button>
  );
}
