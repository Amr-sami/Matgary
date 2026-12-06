// Structured logger. Single-line JSON when LOG_FORMAT=json (production)
// or NODE_ENV=production; otherwise a compact human line for dev. Field
// names are stable so downstream log aggregators don't break when we
// change the wording of a message.
//
// Goals:
//   - Never log tokens, encrypted blobs, or PII (phone numbers are
//     considered PII for inbound webhooks — last 4 digits only).
//   - Always include an `event` name (snake-or-dot-cased namespace) so
//     dashboards can group/filter without parsing the message.
//   - Cheap to call from anywhere without DI plumbing.
//
// Intentionally NOT a wrapper around pino/winston — adding a dep just to
// stringify JSON is overkill for the current footprint. Drop-in compatible
// shape so swapping later is one PR.

import "server-only";
import { getRequestContext } from "./request-context";

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_ORDER: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

function minLevel(): LogLevel {
  const env = (process.env.LOG_LEVEL || "").toLowerCase();
  if (env === "debug" || env === "info" || env === "warn" || env === "error") {
    return env;
  }
  return process.env.NODE_ENV === "production" ? "info" : "debug";
}

function shouldEmit(level: LogLevel): boolean {
  return LEVEL_ORDER[level] >= LEVEL_ORDER[minLevel()];
}

function asJson(): boolean {
  if (process.env.LOG_FORMAT === "json") return true;
  if (process.env.LOG_FORMAT === "pretty") return false;
  return process.env.NODE_ENV === "production";
}

// Strip values that would be expensive or sensitive to serialise. The
// fields we *want* sanitised either match by name or are already objects
// we don't want bleeding into log output (Buffers, Errors-with-stacks,
// big jsonb blobs from raw_metadata).
const SENSITIVE_KEYS = new Set(
  [
    "accessToken",
    "access_token",
    "token",
    "appSecret",
    "app_secret",
    "client_secret",
    "secret",
    "Authorization",
    "authorization",
    "password",
    "passwordHash",
    "rawMetadata",
    "raw_metadata",
    // Informational audit item: keys the original list missed.
    "refreshToken",
    "idToken",
    "pushToken",
    "expoPushToken",
    "apiKey",
    "x-api-key",
    "privateKey",
    "cookie",
    "set-cookie",
    "otp",
    "otpCode",
    "totp",
    "totpSecret",
    "recoveryCodes",
    "verificationCode",
    "resetCode",
    "code_verifier",
    "hmac",
    "signature",
    "nationalId",
    "nationalIdNumber",
    "idNumber",
    "iban",
    "cardNumber",
    "pan",
    "cvv",
    "pin",
  ].map(normaliseKey),
);

/** Case / separator-insensitive key form: "X-Api-Key" → "xapikey". */
function normaliseKey(k: string): string {
  return k.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** "redact" for secrets / identifiers, "phone" for phone numbers (last 4
 *  digits kept, per the header comment), null otherwise. Suffix rules catch
 *  `greenApiToken`, `whatsappCloudToken`, `cronSecret`, `newPassword`… while
 *  leaving counters such as `inputTokens` / `tokenCount` alone. */
function sensitivity(key: string): "redact" | "phone" | null {
  const n = normaliseKey(key);
  if (SENSITIVE_KEYS.has(n)) return "redact";
  if (/(token|secret|password|passwd|apikey|privatekey|otp|sessionid)$/.test(n)) return "redact";
  if (/(phone|msisdn|mobile)(number|e164)?$/.test(n)) return "phone";
  // WhatsApp addressing fields carry the customer's number (second review).
  if (PHONE_KEYS.has(n)) return "phone";
  return null;
}

const PHONE_KEYS = new Set(["to", "chatid", "waid", "recipient", "recipientphone", "wanumber"]);

/**
 * Second review (Info): secrets and PII inside STRING values — typically an
 * `err.message` logged as a string — were emitted verbatim. Every string
 * value is scrubbed:
 *   - drizzle "… params: <bound values>"         → "params: [redacted]"
 *   - "Bearer <token>" / JWTs                     → "[redacted]"
 *   - token=/key=/secret=/password=/signature=… in query strings
 *   - e-mail addresses                            → "***@domain"
 *   - phone numbers (+E.164, 00…, Egyptian 01x…, 201x…) → last 4 digits
 * Identifiers that merely contain digits (UUIDs, `tenant_plan_1796…`
 * references, ids glued to letters / dashes / underscores) are left alone.
 */
export function scrubString(v: string): string {
  let s = v;
  const p = s.search(/\bparams:/);
  if (p >= 0) s = `${s.slice(0, p)}params: [redacted]`;
  s = s.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]");
  s = s.replace(/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, "[redacted-jwt]");
  s = s.replace(
    /([?&;\s](?:access_token|refresh_token|id_token|token|api_?key|key|secret|client_secret|password|pass|signature|hmac|otp)=)[^&\s"']+/gi,
    "$1[redacted]",
  );
  s = s.replace(/(?<![\w+-])(\+\d{10,15}|00\d{10,15}|01[0125]\d{8}|201[0125]\d{8})(?![\w-])/g, (m) => `***${m.slice(-4)}`);
  s = s.replace(/[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g, "***@$1");
  return s;
}

function maskPhone(v: unknown): unknown {
  if (typeof v !== "string") return v;
  const digits = v.replace(/\D/g, "");
  return digits.length > 4 ? `***${digits.slice(-4)}` : "***";
}

function sanitiseValue(v: unknown, depth = 0): unknown {
  if (depth > 4) return "[depth]";
  if (v == null) return v;
  if (typeof v === "string") return scrubString(v);
  if (typeof v === "number" || typeof v === "boolean") {
    return v;
  }
  if (v instanceof Error) {
    // drizzle's "Failed query: … params: …" carries bound customer values.
    return { name: v.name, message: scrubString(v.message) };
  }
  if (Array.isArray(v)) {
    return v.slice(0, 20).map((x) => sanitiseValue(x, depth + 1));
  }
  if (typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      const kind = sensitivity(k);
      if (kind === "redact") {
        // Numbers / booleans (e.g. hasToken: true) carry no secret.
        out[k] =
          val == null || typeof val === "number" || typeof val === "boolean"
            ? val
            : typeof val === "string" && val.length === 0
              ? null
              : "[redacted]";
        continue;
      }
      if (kind === "phone") {
        out[k] = maskPhone(val);
        continue;
      }
      out[k] = sanitiseValue(val, depth + 1);
    }
    return out;
  }
  return String(v);
}

/** Test seam: the sanitiser applied to every log line. */
export const __sanitiseForTests = (v: unknown) => sanitiseValue(v);

export interface LogFields {
  event: string;
  [key: string]: unknown;
}

function emit(level: LogLevel, fields: LogFields): void {
  if (!shouldEmit(level)) return;
  const ts = new Date().toISOString();
  // Auto-decorate every line with the current request id (and tenantId/
  // userId once auth resolves). Per-call fields take precedence so a
  // caller can still override or omit them explicitly.
  const reqCtx = getRequestContext();
  const payload: Record<string, unknown> = {
    ts,
    level,
    ...(reqCtx
      ? {
          requestId: reqCtx.requestId,
          ...(reqCtx.tenantId ? { tenantId: reqCtx.tenantId } : {}),
          ...(reqCtx.userId ? { userId: reqCtx.userId } : {}),
        }
      : {}),
    ...(sanitiseValue(fields) as Record<string, unknown>),
  };
  // Stream selection: warn/error → stderr, info/debug → stdout. Matches
  // how systemd/container log shippers segregate streams.
  const stream =
    level === "warn" || level === "error" ? process.stderr : process.stdout;
  if (asJson()) {
    stream.write(`${JSON.stringify(payload)}\n`);
  } else {
    // Compact dev format: 10:23:01.123 INFO  wa.oauth.start tenantId=… …
    const t = ts.slice(11, 23);
    const rest = Object.entries(payload)
      .filter(([k]) => k !== "ts" && k !== "level" && k !== "event")
      .map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : v}`)
      .join(" ");
    stream.write(
      `${t} ${level.toUpperCase().padEnd(5)} ${payload.event}${rest ? " " + rest : ""}\n`,
    );
  }
}

export const logger = {
  debug(fields: LogFields): void {
    emit("debug", fields);
  },
  info(fields: LogFields): void {
    emit("info", fields);
  },
  warn(fields: LogFields): void {
    emit("warn", fields);
  },
  error(fields: LogFields): void {
    emit("error", fields);
  },
};

/** Returns a logger pre-bound to a set of context fields. Convenient for
 *  per-request loggers that want to stamp every line with the same
 *  tenantId/connectionId/correlationId. */
export function withContext(ctx: Record<string, unknown>) {
  return {
    debug: (f: LogFields) => emit("debug", { ...ctx, ...f }),
    info: (f: LogFields) => emit("info", { ...ctx, ...f }),
    warn: (f: LogFields) => emit("warn", { ...ctx, ...f }),
    error: (f: LogFields) => emit("error", { ...ctx, ...f }),
  };
}
