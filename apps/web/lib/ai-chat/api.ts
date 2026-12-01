/**
 * Browser fetch wrappers for the AI agent routes. Same endpoints, bodies and
 * timeouts as @matgary/api-client/endpoints/ai (which mobile uses through its
 * bearer-token ApiClient); the web rides the session cookie instead.
 */
import type {
  AiChatRequest,
  AiResponse,
  ImportUpdateRowRequest,
  ImportUpdateRowResponse,
  ImportUploadRequest,
  ImportUploadResponse,
  TranscribeRequest,
  TranscribeResponse,
} from "@matgary/api-client/endpoints/ai";

export class AiApiError extends Error {
  readonly code: string | null;
  readonly status: number;
  readonly kind: "timeout" | "offline" | "http";
  constructor(init: { code: string | null; status: number; kind: "timeout" | "offline" | "http"; message?: string }) {
    super(init.message ?? init.code ?? `HTTP ${init.status}`);
    this.name = "AiApiError";
    this.code = init.code;
    this.status = init.status;
    this.kind = init.kind;
  }
}

async function post<T>(path: string, body: unknown, timeoutMs: number): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (e) {
    const aborted = e instanceof DOMException && e.name === "AbortError";
    throw new AiApiError({ code: null, status: 0, kind: aborted ? "timeout" : "offline" });
  } finally {
    clearTimeout(timer);
  }
  const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!res.ok) {
    const code = typeof data?.error === "string" ? data.error : null;
    const message = typeof data?.reason === "string" ? data.reason : typeof data?.message === "string" ? data.message : undefined;
    throw new AiApiError({ code, status: res.status, kind: "http", message });
  }
  return data as T;
}

export const aiChat = (body: AiChatRequest) => post<AiResponse>("/api/ai/chat", body, 90_000);

export const aiConfirm = (token: string, conversationId?: string) =>
  post<AiResponse>("/api/ai/confirm", { token, ...(conversationId ? { conversationId } : {}) }, 30_000);

export const aiImportUpload = (body: ImportUploadRequest) =>
  post<ImportUploadResponse>("/api/ai/import/upload", body, 60_000);

export const aiImportUpdateRow = (body: ImportUpdateRowRequest) =>
  post<ImportUpdateRowResponse>("/api/ai/import/update-row", body, 15_000);

export const aiTranscribe = (body: TranscribeRequest) =>
  post<TranscribeResponse>("/api/ai/transcribe", body, 45_000);
