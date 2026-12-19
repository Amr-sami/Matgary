/**
 * The transport every screen goes through.
 *
 * Pure TypeScript on purpose — no React, no React Native, no expo-*. Anything
 * device-specific (where tokens are stored, which branch is active) is injected,
 * so this same file runs in a Node test with an in-memory store.
 */
import { ApiError, type BlockedCode, blockedCodeOf, classify, VALIDATION_CODES } from "./errors";

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  /** Epoch ms. Derived from the login response's `expiresIn`, not sent by the server. */
  expiresAt: number;
}

/** Injected by the app. On device this is expo-secure-store. */
export interface TokenStore {
  get(): Promise<AuthTokens | null>;
  set(tokens: AuthTokens): Promise<void>;
  clear(): Promise<void>;
}

export interface ApiClientOptions {
  /** e.g. "http://192.168.1.14:3001" — no trailing slash. */
  baseUrl: string;
  tokens: TokenStore;
  /** Active branch, or null to let the server pick the default. */
  getBranchId?: () => string | null;
  /** Called once when the session is unrecoverable. The app signs out here. */
  onSessionLost?: (error: ApiError) => void;
  /**
   * Called, in addition to the throw, whenever a response is one of the four
   * walls (see `BlockedCode`). The app routes here — to the paused screen,
   * billing, or change-password — instead of every screen re-deriving it from
   * the error it caught. The error still propagates to the caller.
   */
  onBlocked?: (code: BlockedCode, error: ApiError) => void;
  timeoutMs?: number;
}

export interface RequestOptions {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  query?: Record<string, string | number | boolean | null | undefined>;
  /** Set false for the two mint routes, which must not carry a stale bearer. */
  auth?: boolean;
  signal?: AbortSignal;
  /** Skip the X-Branch-Id header. Only auth routes want this. */
  noBranch?: boolean;
  /** Extra request headers, e.g. Idempotency-Key on the POS write. */
  headers?: Record<string, string>;
  /** Overrides the client-wide timeout for this one request (uploads). */
  timeoutMs?: number;
  /**
   * Multipart body (uploads). Sent as-is with NO Content-Type header so the
   * runtime writes the boundary itself. Mutually exclusive with `body`.
   */
  formData?: FormData;
}

/** A file to upload — the shape expo-image-picker hands back. */
export interface UploadFilePart {
  /** file:// (native) or blob:/data: (web) URI. */
  uri: string;
  name: string;
  /** MIME type, e.g. image/jpeg. */
  type: string;
  /**
   * Reads the file's bytes. Required on native since Expo 57: the global
   * fetch is expo/fetch, which rejects RN's `{uri}` descriptor ("Unsupported
   * FormDataPart implementation") and only accepts parts with `bytes()`.
   */
  bytes?: () => Promise<Uint8Array>;
}

/** Refresh this long before the token actually expires. */
const REFRESH_SKEW_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 15_000;
/**
 * Uploads carry up to 3 MB; on a ~1 Mbps mobile uplink that is ~25 s, so the
 * JSON timeout would abort every file near the cap.
 */
const UPLOAD_TIMEOUT_MS = 90_000;

export class ApiClient {
  private readonly baseUrl: string;
  private readonly store: TokenStore;
  private readonly getBranchId: () => string | null;
  private readonly onSessionLost?: (error: ApiError) => void;
  private readonly onBlocked?: (code: BlockedCode, error: ApiError) => void;
  private readonly timeoutMs: number;

  /**
   * The single most important field in this file.
   *
   * The server rotates refresh tokens and treats a second use of an already
   * rotated one as theft — it revokes EVERY session the user has. Two requests
   * 401-ing at the same moment would do exactly that to an innocent user. So
   * all callers share one in-flight refresh and await its result.
   */
  private refreshInFlight: Promise<AuthTokens> | null = null;

  /**
   * The newest tokens this client minted or adopted, kept in memory.
   *
   * The in-flight dedupe alone left a window: request B reads the (old) tokens
   * from storage — a keychain read on iOS takes long enough to matter — while
   * request A's refresh is running; A finishes and clears `refreshInFlight`;
   * B then starts a SECOND refresh with the refresh token A just rotated. The
   * server reads that as theft (TOKEN_REUSE_DETECTED) and ends the session:
   * the "انتهت جلستك" sign-out iPhone users hit after the app sat idle. A
   * caller holding an already-rotated refresh token now gets these instead.
   */
  private latest: AuthTokens | null = null;
  /** Refresh tokens this client has already presented (and so burnt). */
  private spent = new Set<string>();

  constructor(opts: ApiClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.store = opts.tokens;
    this.getBranchId = opts.getBranchId ?? (() => null);
    this.onSessionLost = opts.onSessionLost;
    this.onBlocked = opts.onBlocked;
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
    const useAuth = opts.auth !== false;

    if (useAuth) {
      // Proactive: refreshing on a schedule beats refreshing on a 401, because
      // a 401 costs a wasted round trip and, on a write, risks a duplicate.
      const current = await this.store.get();
      if (current && current.expiresAt - Date.now() < REFRESH_SKEW_MS) {
        await this.refresh(current);
      }
    }

    let response = await this.send(path, opts, useAuth);

    // Reactive: the token was revoked mid-flight, or the clock was wrong.
    if (response.status === 401 && useAuth) {
      const code = await peekErrorCode(response);
      // A dead session cannot be refreshed — refreshing would present the
      // refresh token and, if this was a reuse kill, deepen the damage.
      if (code && code !== "TOKEN_EXPIRED" && isDeadSession(code)) {
        await this.killSession(code, 401);
      }
      const current = await this.store.get();
      if (!current) await this.killSession(code, 401);
      await this.refresh(current!);
      response = await this.send(path, opts, useAuth);
    }

    return this.parse<T>(response);
  }

  /** Persist tokens minted by a login. Called by the auth endpoints module. */
  async adoptTokens(accessToken: string, refreshToken: string, expiresIn: number) {
    const next: AuthTokens = {
      accessToken,
      refreshToken,
      expiresAt: Date.now() + expiresIn * 1000,
    };
    this.latest = next;
    await this.store.set(next);
  }

  async currentTokens(): Promise<AuthTokens | null> {
    return this.store.get();
  }

  /**
   * Re-mint the access token NOW, ignoring expiry. The access token carries
   * server-side state as claims (`sub_ok` — the SUBSCRIPTION_REQUIRED wall),
   * and the wall is ANDed with the DB on every route until the token dies
   * (15 min). A caller that just changed that state (paid via Paymob) uses
   * this so the very next read sees the new truth instead of the stale claim.
   * Shares the in-flight dedupe with the proactive/reactive paths, so it can
   * never present a rotated refresh token twice. No-op without a session.
   */
  async forceRefresh(): Promise<void> {
    const current = await this.store.get();
    if (!current) return;
    await this.refresh(current);
  }

  async clearTokens(): Promise<void> {
    this.latest = null;
    await this.store.clear();
  }

  // ---------------------------------------------------------------- internals

  /**
   * Side channel for the walls. Never lets a handler bug mask the real error:
   * the caller still gets the ApiError whether or not the app's hook throws.
   */
  private notifyBlocked(error: ApiError): void {
    if (!this.onBlocked) return;
    const blocked = blockedCodeOf(error.status, error.code);
    if (!blocked) return;
    try {
      this.onBlocked(blocked, error);
    } catch {
      // The app's handler is not our problem to surface here.
    }
  }

  private async refresh(current: AuthTokens): Promise<AuthTokens> {
    if (this.refreshInFlight) return this.refreshInFlight;
    // Already rotated by a refresh that finished after this caller read
    // storage: presenting `current.refreshToken` again would be a reuse kill.
    // Synchronous on purpose — no await between this check and claiming
    // `refreshInFlight`, so two callers cannot both pass it.
    if (this.latest && this.spent.has(current.refreshToken)) {
      return this.latest;
    }
    this.spent.add(current.refreshToken);

    this.refreshInFlight = (async () => {
      // The refresh route reads the OLD access token to compare token_version
      // ("sign out everywhere"). Sending it is what makes that check work.
      const response = await this.send(
        "/api/v1/auth/refresh",
        {
          method: "POST",
          body: { refreshToken: current.refreshToken },
          noBranch: true,
        },
        false,
        { Authorization: `Bearer ${current.accessToken}` },
      );

      if (!response.ok) {
        const code = await peekErrorCode(response);
        await this.killSession(code, response.status);
      }

      const data = (await response.json()) as {
        accessToken: string;
        refreshToken: string;
        expiresIn: number;
      };
      const next: AuthTokens = {
        accessToken: data.accessToken,
        refreshToken: data.refreshToken,
        expiresAt: Date.now() + data.expiresIn * 1000,
      };
      this.latest = next;
      await this.store.set(next);
      return next;
    })();

    try {
      return await this.refreshInFlight;
    } finally {
      this.refreshInFlight = null;
    }
  }

  /** Always throws. Clears storage and notifies the app exactly once. */
  private async killSession(code: string | null, status: number): Promise<never> {
    this.latest = null;
    await this.store.clear();
    const error = new ApiError({
      kind: "session",
      code,
      status,
      message: "Session ended",
    });
    this.onSessionLost?.(error);
    throw error;
  }

  private async send(
    path: string,
    opts: RequestOptions,
    useAuth: boolean,
    extraHeaders: Record<string, string> = {},
  ): Promise<Response> {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) {
      if (v !== null && v !== undefined) url.searchParams.set(k, String(v));
    }

    const headers: Record<string, string> = {
      Accept: "application/json",
      ...opts.headers,
      ...extraHeaders,
    };
    if (opts.body !== undefined && !opts.formData) {
      headers["Content-Type"] = "application/json";
    }

    if (useAuth) {
      const tokens = await this.store.get();
      if (tokens) headers.Authorization = `Bearer ${tokens.accessToken}`;
    }

    if (!opts.noBranch) {
      const branchId = this.getBranchId();
      // Replaces the HttpOnly mg.branch cookie the web uses. The server
      // validates it against the same allow-list, so it grants no new access.
      if (branchId) headers["X-Branch-Id"] = branchId;
    }

    // Two abort sources: our timeout and the caller's (screen unmounted).
    const timer = new AbortController();
    const timeoutId = setTimeout(() => timer.abort(), opts.timeoutMs ?? this.timeoutMs);
    const onCallerAbort = () => timer.abort();
    opts.signal?.addEventListener("abort", onCallerAbort);

    try {
      return await fetch(url.toString(), {
        method: opts.method ?? "GET",
        headers,
        body: opts.formData
          ? opts.formData
          : opts.body === undefined
            ? undefined
            : JSON.stringify(opts.body),
        signal: timer.signal,
      });
    } catch (cause) {
      // fetch rejects for DNS failure, connection refused, and abort alike.
      // Distinguishing them is what lets the outbox decide to queue vs fail.
      if (opts.signal?.aborted) {
        throw new ApiError({ kind: "unknown", message: "Request cancelled" });
      }
      if (timer.signal.aborted) {
        throw new ApiError({ kind: "timeout", message: "Request timed out" });
      }
      // Name the host that failed. A stale EXPO_PUBLIC_API_URL pointing at a
      // LAN IP the Mac no longer holds looks exactly like "the server is down",
      // and without the URL in the message it costs a measurement pass to tell
      // the two apart. Host only — never the path or query, which can carry
      // identifiers.
      throw new ApiError({
        kind: "offline",
        message: `Cannot reach ${url.host}${
          cause instanceof Error ? ` (${cause.message})` : ""
        }`,
      });
    } finally {
      clearTimeout(timeoutId);
      opts.signal?.removeEventListener("abort", onCallerAbort);
    }
  }

  private async parse<T>(response: Response): Promise<T> {
    if (response.status === 204) return undefined as T;

    const text = await response.text();
    let payload: unknown = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        // An nginx/Cloudflare error page, not our API.
        if (!response.ok) {
          throw new ApiError({
            kind: classify(response.status, null),
            status: response.status,
            message: `Non-JSON response (${response.status})`,
          });
        }
      }
    }

    if (!response.ok) {
      const code = readErrorCode(payload);
      const retryAfter = Number(response.headers.get("retry-after"));
      const error = new ApiError({
        kind: classify(response.status, code),
        code,
        status: response.status,
        message: readErrorMessage(payload) ?? code ?? `HTTP ${response.status}`,
        retryAfterSec: Number.isFinite(retryAfter) ? retryAfter : null,
        body: payload,
      });
      this.notifyBlocked(error);
      throw error;
    }

    return payload as T;
  }
}

// -------------------------------------------------------------------- helpers

/**
 * Multipart upload through the same client: bearer, X-Branch-Id, proactive
 * refresh and the 401 retry all apply. `file` goes in the `file` field the
 * upload routes expect; `extraFields` (e.g. `{ kind: "receipt-logo" }`) are
 * appended as plain text parts. React Native's FormData accepts the
 * `{ uri, name, type }` object directly and streams the file from disk.
 */
export function uploadFile<T>(
  c: ApiClient,
  path: string,
  file: UploadFilePart,
  extraFields: Record<string, string> = {},
  opts: Pick<RequestOptions, "signal" | "headers" | "noBranch" | "timeoutMs"> = {},
): Promise<T> {
  const form = new FormData();
  for (const [k, v] of Object.entries(extraFields)) form.append(k, v);
  // RN's FormData polyfill takes the descriptor object; the DOM typing does
  // not know that shape, hence the cast.
  form.append("file", file as unknown as Blob, file.name);
  return c.request<T>(path, {
    timeoutMs: UPLOAD_TIMEOUT_MS,
    ...opts,
    method: "POST",
    formData: form,
  });
}

function isDeadSession(code: string): boolean {
  return (
    code === "INVALID_REFRESH_TOKEN" ||
    code === "TOKEN_REUSE_DETECTED" ||
    code === "SESSION_REVOKED" ||
    code === "NO_TENANT" ||
    code === "USER_NOT_FOUND"
  );
}

/** Reads the code without consuming the body the caller may still need. */
async function peekErrorCode(response: Response): Promise<string | null> {
  try {
    const clone = response.clone();
    return readErrorCode(await clone.json());
  } catch {
    return null;
  }
}

function readErrorCode(payload: unknown): string | null {
  if (payload && typeof payload === "object" && "error" in payload) {
    const value = (payload as { error: unknown }).error;
    if (typeof value === "string") return value;
  }
  return null;
}

function readErrorMessage(payload: unknown): string | null {
  if (payload && typeof payload === "object" && "detail" in payload) {
    const value = (payload as { detail: unknown }).detail;
    if (typeof value === "string") return value;
  }
  // The shared 400 contract ({ error: "VALIDATION_ERROR" | "INVALID_JSON",
  // message }) carries the server's localised first problem in `message`.
  if (payload && typeof payload === "object" && "message" in payload) {
    const code = readErrorCode(payload);
    const value = (payload as { message: unknown }).message;
    // …and routes that keep their own code (collections' INVALID_REQUEST)
    // but add the contract's message + fields.
    const hasFields = Array.isArray((payload as { fields?: unknown }).fields);
    if (code && (VALIDATION_CODES.has(code) || hasFields) && typeof value === "string" && value.trim()) return value;
  }
  return null;
}
