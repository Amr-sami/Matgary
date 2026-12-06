/**
 * Web AI chat (/ai) — pure state helpers. Mirrors the mobile chat screen
 * (apps/mobile/src/app/(app)/ai-chat.tsx + src/lib/chatState.ts) so a store
 * owner gets the same thread behaviour on both surfaces:
 *
 *   • history persisted per tenant + user (localStorage here, MMKV on
 *     mobile) — SEC-26: the web key is `chatStorageScope(tenant, user)`,
 *     never the tenant alone, and every sign-out removes all of it,
 *     capped at MAX_MESSAGES so the request body stays small;
 *   • a per-tenant conversation id (uuid v4) the server keys its context
 *     store by — rotated on "new chat";
 *   • id-based append dedup (a double-fire can never duplicate a turn);
 *   • the same lossy block → history-text collapse the server reads as
 *     prior-turn context.
 *
 * No React, no DOM globals: storage is injected so this is unit-testable.
 */
import {
  parseNumberField,
  type NumberFieldSpec,
  type NumberParse,
} from "@/lib/forms/number-field";
import type {
  AiBlock,
  AiResponse,
  EditableImportColumn,
} from "@matgary/api-client/endpoints/ai";

export const MAX_MESSAGES = 30;
// v3 (SEC-26): keyed by `${tenantId}:${userId}`. The v2 / unversioned keys
// were per tenant only; they are never read again and are purged at sign-out
// (lib/offline/device-session.ts removes every key starting with "ai-chat:").
export const HISTORY_KEY_PREFIX = "ai-chat:history:v3:";
export const CONVERSATION_KEY_PREFIX = "ai-chat:conversationId:v3:";
/** Prefix shared by every AI chat key, past and present. */
export const AI_CHAT_KEY_PREFIX = "ai-chat:";

/** The storage scope of one account on one store, or null when either is
 *  unknown (then nothing is persisted). */
export function chatStorageScope(tenantId: string | null, userId: string | null): string | null {
  return tenantId && userId ? `${tenantId}:${userId}` : null;
}
/** Same version string as mobile AiConsent — bump both together. */
export const AI_CONSENT_VERSION = "2026-12-01";

export type UserMessage = { id: string; role: "user"; content: string };
export type AssistantMessage = {
  id: string;
  role: "assistant";
  blocks: AiBlock[];
  locale: AiResponse["locale"];
};
export type ChatMessage = UserMessage | AssistantMessage;

/** Minimal subset of the Web Storage API (window.localStorage satisfies it). */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/* ───────────────────────────── ids ───────────────────────────── */

/** RFC 4122 v4 uuid. Prefers crypto.getRandomValues when available. */
export function makeUuid(): string {
  const bytes = new Uint8Array(16);
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c?.getRandomValues) c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const s = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20, 32)}`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (s: unknown): s is string => typeof s === "string" && UUID_RE.test(s);

/** Append unless a message with the same id is already present. First wins. */
export function appendUnique<T extends { id: string }>(prev: T[], msg: T): T[] {
  if (prev.some((m) => m.id === msg.id)) return prev;
  return [...prev, msg];
}

/* ───────────────────────── persistence ───────────────────────── */

function isChatMessage(m: unknown): m is ChatMessage {
  if (!m || typeof m !== "object") return false;
  const r = m as Record<string, unknown>;
  if (typeof r.id !== "string") return false;
  if (r.role === "user") return typeof r.content === "string";
  if (r.role === "assistant") return Array.isArray(r.blocks);
  return false;
}

export function loadHistory(store: KeyValueStore | null, tenantId: string | null): ChatMessage[] {
  if (!store || !tenantId) return [];
  try {
    const raw = store.getItem(HISTORY_KEY_PREFIX + tenantId);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isChatMessage).slice(-MAX_MESSAGES);
  } catch {
    return [];
  }
}

export function saveHistory(
  store: KeyValueStore | null,
  tenantId: string | null,
  messages: ChatMessage[],
): void {
  if (!store || !tenantId) return;
  try {
    if (messages.length === 0) store.removeItem(HISTORY_KEY_PREFIX + tenantId);
    else store.setItem(HISTORY_KEY_PREFIX + tenantId, JSON.stringify(messages.slice(-MAX_MESSAGES)));
  } catch {
    /* quota / private mode — best effort */
  }
}

export function loadOrCreateConversationId(
  store: KeyValueStore | null,
  tenantId: string | null,
): string {
  if (!store || !tenantId) return makeUuid();
  const key = CONVERSATION_KEY_PREFIX + tenantId;
  try {
    const existing = store.getItem(key);
    if (isUuid(existing)) return existing;
  } catch {
    /* fall through */
  }
  return rotateConversationId(store, tenantId);
}

export function rotateConversationId(store: KeyValueStore | null, tenantId: string | null): string {
  const fresh = makeUuid();
  if (store && tenantId) {
    try {
      store.setItem(CONVERSATION_KEY_PREFIX + tenantId, fresh);
    } catch {
      /* ignore */
    }
  }
  return fresh;
}

/* ─────────────────────────── consent ─────────────────────────── */

export const consentKey = (userId: string | null) =>
  `ai-consent:${AI_CONSENT_VERSION}:${userId ?? "anon"}`;

export function hasAiConsent(store: KeyValueStore | null, userId: string | null): boolean {
  if (!store) return false;
  try {
    return store.getItem(consentKey(userId)) === "1";
  } catch {
    return false;
  }
}

export function grantAiConsent(store: KeyValueStore | null, userId: string | null): void {
  try {
    store?.setItem(consentKey(userId), "1");
  } catch {
    /* ignore — consent still holds for this page view */
  }
}

/* ───────────────────────── request shape ─────────────────────── */

/**
 * Collapse an assistant turn into the text the server reads as prior-turn
 * context. Lossy by design — identical to mobile's blocksToHistoryText.
 */
export function blocksToHistoryText(blocks: AiBlock[]): string {
  const parts: string[] = [];
  for (const b of blocks) {
    switch (b.kind) {
      case "text":
        parts.push(b.text);
        break;
      case "chart":
        parts.push(`[chart: ${b.title}]`);
        break;
      case "table":
        parts.push(`[table: ${b.title}, ${b.rows.length} rows]`);
        break;
      case "kpi":
        parts.push(`[kpi: ${b.items.map((i) => `${i.label}=${i.value}`).join(", ")}]`);
        break;
      case "confirmation":
        parts.push(`[awaiting confirmation: ${b.title}]`);
        break;
      case "product_card":
        parts.push(`[product_card: ${b.name} · ${b.price} ${b.currency}]`);
        break;
      case "clarification":
        parts.push(`[clarification: ${b.title} · ${b.options.length} options]`);
        break;
      case "comparison":
        parts.push(`[comparison: ${b.title} · ${b.entities.length} entities]`);
        break;
      case "inventory_summary":
        parts.push(
          `[inventory_summary: ${b.totalProducts} total, ${b.lowStockCount} low, ${b.outOfStockCount} oos]`,
        );
        break;
      case "sales_summary":
        parts.push(`[sales_summary: ${b.periodLabel} · revenue=${b.revenue} orders=${b.orders}]`);
        break;
      case "warning":
        parts.push(`[warning:${b.severity}:${b.code}: ${b.title}]`);
        break;
      case "knowledge_answer":
        parts.push(`[knowledge_answer: ${b.answer.slice(0, 200)} · sources=${b.sources.length}]`);
        break;
      case "rollback_preview":
        parts.push(`[rollback_preview: ${b.title}]`);
        break;
      case "rollback_result":
        parts.push(`[rollback_result: ${b.title}]`);
        break;
      case "rollback_conflict":
        parts.push(`[rollback_conflict:${b.kind_detail}: ${b.title}]`);
        break;
      case "import_preview":
        parts.push(
          `[import_preview: session=${b.sessionId.slice(0, 8)}… file=${b.fileName} create=${b.toCreate} update=${b.toUpdate} issues=${b.invalid + b.missing + b.ambiguous}]`,
        );
        break;
      case "editable_import_preview":
        parts.push(
          `[editable_import_preview: session=${b.sessionId.slice(0, 8)}… file=${b.fileName} rows=${b.totalRows} create=${b.toCreate} update=${b.toUpdate} ready=${b.readyToConfirm}]`,
        );
        break;
      case "import_question":
        parts.push(`[import_question: session=${b.sessionId.slice(0, 8)}… questions=${b.questions.length}]`);
        break;
      case "import_result":
        parts.push(
          `[import_result: created=${b.created} updated=${b.updated} skipped=${b.skipped} failed=${b.failed} group=${b.operationGroupId?.slice(0, 8) ?? "n/a"}]`,
        );
        break;
      case "import_conflict":
        parts.push(`[import_conflict: reversed=${b.reversed} conflicted=${b.conflicted} failed=${b.failed}]`);
        break;
      case "bulk_preview":
        parts.push(
          `[bulk_preview: ${b.mode} ${b.value} · matched=${b.totalMatched} eligible=${b.totalEligible} totalDelta=${b.totalPriceDelta}]`,
        );
        break;
      case "bulk_result":
        parts.push(`[bulk_result: updated=${b.updated} skipped=${b.skipped} failed=${b.failed}]`);
        break;
    }
  }
  return parts.join("\n");
}

export function toRequestMessages(history: ChatMessage[]) {
  return history.map((m) =>
    m.role === "user"
      ? { role: "user" as const, content: m.content }
      : { role: "assistant" as const, content: blocksToHistoryText(m.blocks) || "…" },
  );
}

/** Build the assistant message for a chat/confirm response (never empty). */
export function assistantFromResponse(
  res: Pick<AiResponse, "blocks" | "locale" | "turnId">,
  fallbackId: string,
): AssistantMessage {
  return {
    id: res.turnId ?? fallbackId,
    role: "assistant",
    blocks: res.blocks.length > 0 ? res.blocks : [{ kind: "text", text: "…" }],
    locale: res.locale,
  };
}

/** Index of the last user message — the turn a "retry" re-sends. */
export function lastUserIndex(messages: ChatMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i]!.role === "user") return i;
  return -1;
}

/* ──────────────────────────── errors ─────────────────────────── */

export type ChatErrorKey =
  | "errorDisabled"
  | "errorBusy"
  | "errorQuota"
  | "errorRateLimited"
  | "errorTimeout"
  | "errorFailed";

/** Same mapping as mobile's onError (plus RATE_LIMITED, which mobile folds into "failed"). */
export function chatErrorKey(code: string | null, kind: "timeout" | "offline" | "http" | null): ChatErrorKey {
  if (code === "AI_DISABLED") return "errorDisabled";
  if (code === "AI_BUSY") return "errorBusy";
  if (code === "AI_QUOTA_REACHED") return "errorQuota";
  if (code === "RATE_LIMITED") return "errorRateLimited";
  if (kind === "timeout") return "errorTimeout";
  return "errorFailed";
}

/** A retry is pointless for these — the user can't fix them by retrying now. */
export const isRetryable = (key: ChatErrorKey) => key !== "errorDisabled" && key !== "errorQuota";

export type ConfirmErrorKey = "rejected" | "branchMismatch" | "forbidden" | "failed";
export function confirmErrorKey(code: string | null): ConfirmErrorKey {
  if (code === "CONFIRMATION_REJECTED") return "rejected";
  if (code === "BRANCH_MISMATCH") return "branchMismatch";
  if (code === "FORBIDDEN") return "forbidden";
  return "failed";
}

export type VoiceErrorKey =
  | "errorRateLimited"
  | "errorAudioTooLarge"
  | "errorAudioTooShort"
  | "errorNoServiceKey"
  | "errorEmptyTranscript"
  | "errorNoNetwork"
  | "errorGeneric";
export function voiceErrorKey(code: string | null, kind: "timeout" | "offline" | "http" | null): VoiceErrorKey {
  switch (code) {
    case "RATE_LIMITED":
      return "errorRateLimited";
    case "AUDIO_TOO_LARGE":
      return "errorAudioTooLarge";
    case "AUDIO_TOO_SHORT":
      return "errorAudioTooShort";
    case "NO_PROVIDER_KEY":
      return "errorNoServiceKey";
    case "EMPTY_TRANSCRIPT":
      return "errorEmptyTranscript";
  }
  return kind === "offline" || kind === "timeout" ? "errorNoNetwork" : "errorGeneric";
}

export type UploadErrorKey = "fileTooLarge" | "unsupportedFile" | "uploadFailed" | "disabled";
export function uploadErrorKey(code: string | null): UploadErrorKey {
  if (code === "FILE_TOO_LARGE") return "fileTooLarge";
  if (code === "UNSUPPORTED_FORMAT" || code === "MIME_MISMATCH") return "unsupportedFile";
  if (code === "AI_DISABLED") return "disabled";
  return "uploadFailed";
}

/* ──────────────────────── attachments / voice ────────────────── */

export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
export const IMPORT_ACCEPT =
  ".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** Client-side pre-check before /api/ai/import/upload (server re-validates). */
export function checkImportFile(
  name: string,
  size: number,
  type: string,
): { ok: true; mimeType: string } | { ok: false; error: UploadErrorKey } {
  const lower = name.toLowerCase();
  const isCsv = lower.endsWith(".csv");
  if (!isCsv && !lower.endsWith(".xlsx")) return { ok: false, error: "unsupportedFile" };
  if (size > MAX_UPLOAD_BYTES) return { ok: false, error: "fileTooLarge" };
  const mimeType =
    type && type !== "application/octet-stream"
      ? type
      : isCsv
        ? "text/csv"
        : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  return { ok: true, mimeType };
}

/** MediaRecorder containers the transcribe route accepts, best first. */
export const RECORDER_MIME_CANDIDATES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/ogg",
  "audio/mp4",
] as const;

/** Server-side ALLOWED_MIME has no codec params — strip them. */
export function baseAudioMime(mime: string): string {
  const base = (mime.split(";")[0] ?? "").trim().toLowerCase();
  return base || "audio/webm";
}

export function pickRecorderMime(isSupported: (m: string) => boolean): string | null {
  for (const m of RECORDER_MIME_CANDIDATES) if (isSupported(m)) return m;
  return null;
}

/** Same floor as mobile VoiceRecorder (< 300 ms → "too short"). */
export const MIN_RECORDING_MS = 300;
/** Keep well under the server's 10 MB cap. */
export const MAX_RECORDING_MS = 2 * 60 * 1000;

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/* ─────────────────────────── formatting ──────────────────────── */

/** "m:ss" left on a confirmation token. */
export function countdownParts(secondsLeft: number): { m: string; s: string } {
  const sec = Math.max(0, Math.floor(secondsLeft));
  return { m: String(Math.floor(sec / 60)), s: String(sec % 60).padStart(2, "0") };
}

/** Fill `{name}` placeholders in a dictionary string. */
export function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (all, k: string) => (k in vars ? String(vars[k]) : all));
}

export function formatMoney(n: number, currency: string | undefined, locale: "ar" | "en"): string {
  const code = currency || "EGP";
  const num = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(n);
  if (code === "EGP") return locale === "ar" ? `${num} ج.م` : `EGP ${num}`;
  return `${num} ${code}`;
}

export function formatNum(n: number): string {
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(n);
}

/** Format a table / comparison cell by its declared column format. */
export function formatCell(
  value: string | number | null | undefined,
  format: "money" | "number" | "text" | "date" | "percent" | undefined,
  currency: string | undefined,
  locale: "ar" | "en",
): string {
  if (value === null || value === undefined || value === "") return "—";
  const n = typeof value === "number" ? value : Number(value);
  switch (format) {
    case "money":
      return Number.isFinite(n) ? formatMoney(n, currency, locale) : String(value);
    case "number":
      return Number.isFinite(n) ? formatNum(n) : String(value);
    case "percent":
      return Number.isFinite(n) ? `${formatNum(n)}%` : String(value);
    case "date": {
      const d = new Date(String(value));
      return Number.isNaN(d.getTime())
        ? String(value)
        : d.toLocaleDateString(locale === "ar" ? "ar-EG" : "en-GB", { numberingSystem: "latn" });
    }
    default:
      return String(value);
  }
}

/** Editable import cell → <input> value. */
export function cellToInput(value: string | number | null | undefined, col: EditableImportColumn): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number" && col.type === "integer") return String(Math.trunc(value));
  return String(value);
}

/** Number rules per editable column type (input-validation pass). Money and
 *  integers are non-negative product fields (price, cost, quantity, threshold);
 *  a generic "number" keeps its sign. The server adapter still revalidates. */
export function importCellSpec(col: EditableImportColumn): NumberFieldSpec | null {
  switch (col.type) {
    case "money":
      return { kind: "money", optional: true };
    case "integer":
      return { kind: "integer", optional: true };
    case "number":
      return { kind: "decimal", decimals: 6, allowNegative: true, optional: true };
    default:
      return null;
  }
}

/** Parse an editable cell. Numeric columns use the shared parser (the web
 *  used to strip "," as thousands while mobile read it as a decimal point,
 *  and integers were truncated 2.7 → 2); junk / 2.7 in an integer column /
 *  12.345 in a money column are errors, never coerced. */
export function parseImportCell(raw: string, col: EditableImportColumn): NumberParse | null {
  const spec = importCellSpec(col);
  return spec ? parseNumberField(raw, spec) : null;
}

/**
 * <input> value → payload for /api/ai/import/update-row. Returns `undefined`
 * when a numeric cell is invalid: the caller shows the inline error and does
 * NOT send it (the server adapter would otherwise floor / strip it).
 */
export function inputToCell(raw: string, col: EditableImportColumn): string | number | null | undefined {
  const s = raw.trim();
  if (s === "") return null;
  const r = parseImportCell(raw, col);
  if (!r) return s;
  return r.ok ? r.value : undefined;
}

/** Stringify a rollback state value for display. */
export function stateValue(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "object") {
    try {
      return JSON.stringify(v);
    } catch {
      return "—";
    }
  }
  return String(v);
}
