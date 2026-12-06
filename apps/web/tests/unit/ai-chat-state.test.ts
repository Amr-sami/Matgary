import { describe, expect, it } from "vitest";
import type { AiBlock } from "@matgary/api-client/endpoints/ai";
import {
  AI_CONSENT_VERSION,
  MAX_MESSAGES,
  HISTORY_KEY_PREFIX,
  CONVERSATION_KEY_PREFIX,
  AI_CHAT_KEY_PREFIX,
  chatStorageScope,
  appendUnique,
  assistantFromResponse,
  baseAudioMime,
  blocksToHistoryText,
  bytesToBase64,
  cellToInput,
  chatErrorKey,
  checkImportFile,
  confirmErrorKey,
  consentKey,
  countdownParts,
  fill,
  formatCell,
  grantAiConsent,
  hasAiConsent,
  inputToCell,
  isRetryable,
  isUuid,
  lastUserIndex,
  loadHistory,
  loadOrCreateConversationId,
  makeUuid,
  pickRecorderMime,
  rotateConversationId,
  saveHistory,
  toRequestMessages,
  uploadErrorKey,
  voiceErrorKey,
  type ChatMessage,
  type KeyValueStore,
} from "@/lib/ai-chat/state";

function memStore(): KeyValueStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const user = (id: string, content = "hi"): ChatMessage => ({ id, role: "user", content });
const bot = (id: string, blocks: AiBlock[] = [{ kind: "text", text: "ok" }]): ChatMessage => ({
  id,
  role: "assistant",
  blocks,
  locale: "ar",
});

describe("ids + dedup", () => {
  it("makes v4 uuids", () => {
    const a = makeUuid();
    expect(isUuid(a)).toBe(true);
    expect(a[14]).toBe("4");
    expect(makeUuid()).not.toBe(a);
  });
  it("appendUnique keeps the first occurrence", () => {
    const prev = [user("a")];
    expect(appendUnique(prev, user("a", "dup"))).toBe(prev);
    expect(appendUnique(prev, user("b"))).toHaveLength(2);
  });
});

describe("history persistence", () => {
  it("is per tenant, filters junk and caps length", () => {
    const s = memStore();
    const many = Array.from({ length: MAX_MESSAGES + 5 }, (_, i) => user(`u${i}`));
    saveHistory(s, "t1", many);
    expect(loadHistory(s, "t1")).toHaveLength(MAX_MESSAGES);
    expect(loadHistory(s, "t2")).toEqual([]);
    s.setItem(HISTORY_KEY_PREFIX + "t3", JSON.stringify([user("x"), { id: 1 }, { id: "y", role: "system" }, null]));
    expect(loadHistory(s, "t3").map((m) => m.id)).toEqual(["x"]);
    s.setItem(HISTORY_KEY_PREFIX + "t4", "{not json");
    expect(loadHistory(s, "t4")).toEqual([]);
  });
  it("saving an empty thread removes the key", () => {
    const s = memStore();
    saveHistory(s, "t1", [user("a")]);
    saveHistory(s, "t1", []);
    expect(s.data.size).toBe(0);
  });
  it("SEC-26: the storage scope is tenant + user, and old per-tenant keys are never read", () => {
    const s = memStore();
    expect(chatStorageScope("t1", "uA")).toBe("t1:uA");
    expect(chatStorageScope("t1", null)).toBeNull();
    expect(chatStorageScope(null, "uA")).toBeNull();
    saveHistory(s, chatStorageScope("t1", "uA"), [user("a")]);
    expect(loadHistory(s, chatStorageScope("t1", "uB"))).toEqual([]);
    expect(loadHistory(s, chatStorageScope("t1", "uA")).map((m) => m.id)).toEqual(["a"]);
    s.setItem("ai-chat:history:v2:t1", JSON.stringify([user("legacy")]));
    expect(loadHistory(s, chatStorageScope("t1", "uB"))).toEqual([]);
    expect(HISTORY_KEY_PREFIX.startsWith(AI_CHAT_KEY_PREFIX)).toBe(true);
    expect(CONVERSATION_KEY_PREFIX.startsWith(AI_CHAT_KEY_PREFIX)).toBe(true);
  });
  it("no tenant / no storage → empty, no throw", () => {
    expect(loadHistory(null, "t")).toEqual([]);
    expect(loadHistory(memStore(), null)).toEqual([]);
  });
});

describe("conversation id", () => {
  it("is stable per tenant until rotated", () => {
    const s = memStore();
    const a = loadOrCreateConversationId(s, "t1");
    expect(loadOrCreateConversationId(s, "t1")).toBe(a);
    expect(loadOrCreateConversationId(s, "t2")).not.toBe(a);
    const b = rotateConversationId(s, "t1");
    expect(b).not.toBe(a);
    expect(loadOrCreateConversationId(s, "t1")).toBe(b);
  });
  it("replaces a corrupted stored id", () => {
    const s = memStore();
    s.setItem("ai-chat:conversationId:t1", "nope");
    expect(isUuid(loadOrCreateConversationId(s, "t1"))).toBe(true);
  });
});

describe("consent", () => {
  it("uses the mobile version string, per user", () => {
    expect(AI_CONSENT_VERSION).toBe("2026-12-01");
    expect(consentKey("u1")).toContain("2026-12-01");
    const s = memStore();
    expect(hasAiConsent(s, "u1")).toBe(false);
    grantAiConsent(s, "u1");
    expect(hasAiConsent(s, "u1")).toBe(true);
    expect(hasAiConsent(s, "u2")).toBe(false);
    expect(hasAiConsent(null, "u1")).toBe(false);
  });
});

describe("request shape", () => {
  it("collapses assistant blocks to history text", () => {
    const text = blocksToHistoryText([
      { kind: "text", text: "hello" },
      { kind: "kpi", items: [{ label: "Revenue", value: "10" }] },
      { kind: "table", title: "Top", columns: [], rows: [{}, {}] },
      {
        kind: "confirmation",
        title: "Delete X",
        summary: "",
        actionLabel: "Delete",
        token: "t",
        expiresAt: new Date().toISOString(),
      },
    ]);
    expect(text).toBe("hello\n[kpi: Revenue=10]\n[table: Top, 2 rows]\n[awaiting confirmation: Delete X]");
  });
  it("maps the thread to the chat body, never sending empty assistant content", () => {
    expect(toRequestMessages([user("a", "q"), bot("b", [])])).toEqual([
      { role: "user", content: "q" },
      { role: "assistant", content: "…" },
    ]);
  });
  it("builds the assistant turn from a response", () => {
    expect(assistantFromResponse({ blocks: [], locale: "en", turnId: "T" }, "F")).toEqual({
      id: "T",
      role: "assistant",
      blocks: [{ kind: "text", text: "…" }],
      locale: "en",
    });
    expect(assistantFromResponse({ blocks: [{ kind: "text", text: "x" }], locale: "ar" }, "F").id).toBe("F");
  });
  it("finds the last user turn for retry", () => {
    expect(lastUserIndex([user("a"), bot("b"), user("c")])).toBe(2);
    expect(lastUserIndex([bot("b")])).toBe(-1);
  });
});

describe("error mapping", () => {
  it("chat errors match mobile copy keys", () => {
    expect(chatErrorKey("AI_QUOTA_REACHED", "http")).toBe("errorQuota");
    expect(chatErrorKey("AI_DISABLED", "http")).toBe("errorDisabled");
    expect(chatErrorKey("AI_BUSY", "http")).toBe("errorBusy");
    expect(chatErrorKey("RATE_LIMITED", "http")).toBe("errorRateLimited");
    expect(chatErrorKey(null, "timeout")).toBe("errorTimeout");
    expect(chatErrorKey("AI_REQUEST_FAILED", "http")).toBe("errorFailed");
    expect(isRetryable("errorQuota")).toBe(false);
    expect(isRetryable("errorBusy")).toBe(true);
  });
  it("confirm / voice / upload errors", () => {
    expect(confirmErrorKey("BRANCH_MISMATCH")).toBe("branchMismatch");
    expect(confirmErrorKey("X")).toBe("failed");
    expect(voiceErrorKey("EMPTY_TRANSCRIPT", "http")).toBe("errorEmptyTranscript");
    expect(voiceErrorKey(null, "offline")).toBe("errorNoNetwork");
    expect(voiceErrorKey("INTERNAL", "http")).toBe("errorGeneric");
    expect(uploadErrorKey("MIME_MISMATCH")).toBe("unsupportedFile");
    expect(uploadErrorKey("FILE_TOO_LARGE")).toBe("fileTooLarge");
  });
});

describe("attachments + voice", () => {
  it("pre-checks import files", () => {
    expect(checkImportFile("a.pdf", 10, "application/pdf")).toEqual({ ok: false, error: "unsupportedFile" });
    expect(checkImportFile("a.csv", 3 * 1024 * 1024, "text/csv")).toEqual({ ok: false, error: "fileTooLarge" });
    expect(checkImportFile("A.CSV", 10, "")).toEqual({ ok: true, mimeType: "text/csv" });
    expect(checkImportFile("b.xlsx", 10, "application/octet-stream")).toEqual({
      ok: true,
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
  });
  it("picks a supported recorder mime and strips codecs for the server", () => {
    expect(pickRecorderMime((m) => m === "audio/mp4")).toBe("audio/mp4");
    expect(pickRecorderMime(() => false)).toBeNull();
    expect(baseAudioMime("audio/webm;codecs=opus")).toBe("audio/webm");
  });
  it("base64-encodes bytes", () => {
    expect(bytesToBase64(new Uint8Array([104, 105]))).toBe("aGk=");
  });
});

describe("formatting", () => {
  it("countdown + template fill", () => {
    expect(countdownParts(125)).toEqual({ m: "2", s: "05" });
    expect(countdownParts(-3)).toEqual({ m: "0", s: "00" });
    expect(fill("Expires in {m}:{s} {x}", { m: 1, s: "09" })).toBe("Expires in 1:09 {x}");
  });
  it("formats cells by column format", () => {
    expect(formatCell(1234.5, "money", "EGP", "en")).toBe("EGP 1,234.5");
    expect(formatCell(1234, "money", "EGP", "ar")).toBe("1,234 ج.م");
    expect(formatCell("12", "percent", undefined, "en")).toBe("12%");
    expect(formatCell(null, "number", undefined, "en")).toBe("—");
    expect(formatCell("abc", "number", undefined, "en")).toBe("abc");
  });
  it("round-trips editable cells", () => {
    const int = { key: "q", label: "Q", type: "integer", editable: true, required: false } as const;
    const money = { ...int, type: "money" } as const;
    const text = { ...int, type: "text" } as const;
    expect(cellToInput(3.9, int)).toBe("3");
    expect(inputToCell("1,200.5", money)).toBe(1200.5);
    // Validation pass: integers are never truncated and junk is never sent —
    // undefined = invalid, the cell shows the error and nothing is PATCHed.
    expect(inputToCell("7.8", int)).toBeUndefined();
    expect(inputToCell("  ", text)).toBeNull();
    expect(inputToCell("x1", money)).toBeUndefined();
  });
});
