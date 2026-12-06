// Green API outbound transport with SSRF guards (audit SEC-03 / G-4).
//
// The Green API base URL is tenant-supplied (Settings → WhatsApp → "service
// URL"), so every request built from it is treated as hostile until proven
// otherwise:
//
//   1. Allow-list. Only `https://` on port 443, no userinfo / path / query /
//      fragment, and a hostname that is EXACTLY one of Green API's documented
//      API hosts: the legacy shared `api.green-api.com` / `api.greenapi.com`
//      or a per-instance pool host `NNNN.api.greenapi.com` /
//      `NNNN.api.green-api.com` (the "apiUrl" shown in the Green API console,
//      e.g. https://7105.api.greenapi.com). Anchored on the full host, so
//      IP literals, localhost, alternate encodings and look-alike suffixes
//      are refused before any DNS lookup. Checked on save AND before every
//      request (rows written before this check existed are re-validated).
//   2. Connect-time address check. The socket's DNS lookup goes through
//      `safeLookup`, which refuses the connection if ANY resolved address is
//      not public unicast (lib/net/ip-policy.ts). Because the vetted answer is
//      the one the socket connects to, a DNS-rebinding answer cannot swap in
//      an internal address between "check" and "connect".
//   3. No redirects. node:https never follows them; a 3xx is an error.
//   4. No reflection. Callers get a normalised result code only — never the
//      upstream body, headers or error text. Details go to the server log,
//      with the instance token scrubbed.
//
// Node's global fetch cannot take a custom lookup without the `undici`
// package, so this uses node:https directly.

import "server-only";
import https from "node:https";
import dns from "node:dns";
import type { LookupAddress } from "node:dns";
import { isPublicAddress } from "@/lib/net/ip-policy";
import { logger } from "@/lib/logger";

export { GREEN_API_DEFAULT_BASE, validateGreenApiBaseUrl } from "./green-api-url";
import { validateGreenApiBaseUrl } from "./green-api-url";

type LookupCallback = (
  err: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

type DnsLookupAll = (hostname: string) => Promise<LookupAddress[]>;

const defaultDnsLookup: DnsLookupAll = (hostname) =>
  dns.promises.lookup(hostname, { all: true, verbatim: true });

export class BlockedDestinationError extends Error {
  readonly code = "BLOCKED_DESTINATION";
  constructor() {
    super("destination resolves to a non-public address");
    this.name = "BlockedDestinationError";
  }
}

/**
 * A `lookup` for net/tls sockets that refuses non-public destinations. Every
 * address must be public — a mixed answer (one public, one private) is
 * refused rather than filtered, since it is a rebinding signature.
 */
export function makeSafeLookup(resolve: DnsLookupAll = defaultDnsLookup) {
  return function safeLookup(
    hostname: string,
    options: { all?: boolean } | number | undefined,
    callback: LookupCallback,
  ): void {
    const all = typeof options === "object" && options !== null && options.all === true;
    resolve(hostname).then(
      (addrs) => {
        if (!addrs.length || !addrs.every((a) => isPublicAddress(a.address))) {
          const err = new BlockedDestinationError() as unknown as NodeJS.ErrnoException;
          callback(err, all ? [] : "", undefined);
          return;
        }
        if (all) callback(null, addrs);
        else callback(null, addrs[0]!.address, addrs[0]!.family);
      },
      (err: NodeJS.ErrnoException) => callback(err, all ? [] : "", undefined),
    );
  };
}

export type GreenApiFailureCode =
  | "GREEN_API_NOT_CONFIGURED"
  | "INVALID_GREEN_API_URL"
  | "BLOCKED_DESTINATION"
  | "UPSTREAM_REDIRECT"
  | "UPSTREAM_UNAUTHORIZED"
  | "UPSTREAM_RATE_LIMITED"
  | "UPSTREAM_ERROR"
  | "UPSTREAM_TIMEOUT"
  | "NETWORK_ERROR";

export type GreenApiResult =
  | { ok: true; idMessage?: string }
  | { ok: false; code: GreenApiFailureCode; upstreamStatus?: number };

export interface RawResponse {
  status: number;
  body: string;
}

export interface TransportRequest {
  host: string;
  path: string;
  body: Uint8Array;
  contentType: string;
  timeoutMs: number;
}

export type Transport = (req: TransportRequest) => Promise<RawResponse>;

const MAX_RESPONSE_BYTES = 64 * 1024;

/** The production transport: node:https, pinned through `safeLookup`,
 *  never following redirects, with a response-size cap. */
export function makeHttpsTransport(resolve?: DnsLookupAll): Transport {
  const lookup = makeSafeLookup(resolve);
  return (r) =>
    new Promise<RawResponse>((resolveP, reject) => {
      const req = https.request(
        {
          protocol: "https:",
          hostname: r.host,
          servername: r.host,
          port: 443,
          path: r.path,
          method: "POST",
          agent: false,
          lookup: lookup as unknown as typeof dns.lookup,
          headers: {
            "content-type": r.contentType,
            "content-length": String(r.body.byteLength),
            accept: "application/json",
          },
          timeout: r.timeoutMs,
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on("data", (c: Buffer) => {
            size += c.length;
            if (size <= MAX_RESPONSE_BYTES) chunks.push(c);
            else res.destroy();
          });
          res.on("end", () =>
            resolveP({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
          );
          res.on("close", () =>
            resolveP({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
          );
          res.on("error", reject);
        },
      );
      req.on("timeout", () => req.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
      req.on("error", reject);
      req.end(Buffer.from(r.body));
    });
}

let transport: Transport = makeHttpsTransport();

/** Test seam: swap the transport (tests never reach the network). */
export function __setGreenApiTransportForTests(t: Transport | null): void {
  transport = t ?? makeHttpsTransport();
}

function scrub(text: string, secrets: string[]): string {
  let out = text.slice(0, 300);
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join("[redacted]");
  return out;
}

export interface GreenApiCall {
  baseUrl: string;
  instanceId: string;
  token: string;
  method: "sendMessage" | "sendFileByUpload";
  body: Uint8Array;
  contentType: string;
  timeoutMs?: number;
}

/** Perform one Green API POST. Never throws; never returns upstream text. */
export async function greenApiPost(call: GreenApiCall): Promise<GreenApiResult> {
  if (!call.instanceId || !call.token) return { ok: false, code: "GREEN_API_NOT_CONFIGURED" };
  const v = validateGreenApiBaseUrl(call.baseUrl);
  if (!v.ok) {
    logger.warn({ event: "wa.greenapi.url_rejected" });
    return { ok: false, code: "INVALID_GREEN_API_URL" };
  }
  const host = new URL(v.base).hostname;
  const path = `/waInstance${encodeURIComponent(call.instanceId)}/${call.method}/${encodeURIComponent(call.token)}`;
  let res: RawResponse;
  try {
    res = await transport({
      host,
      path,
      body: call.body,
      contentType: call.contentType,
      timeoutMs: call.timeoutMs ?? 15_000,
    });
  } catch (err) {
    const e = err as { code?: string; name?: string; message?: string };
    const code: GreenApiFailureCode =
      e?.code === "BLOCKED_DESTINATION" || e instanceof BlockedDestinationError
        ? "BLOCKED_DESTINATION"
        : e?.code === "ETIMEDOUT" || e?.name === "TimeoutError"
          ? "UPSTREAM_TIMEOUT"
          : "NETWORK_ERROR";
    logger.warn({
      event: "wa.greenapi.transport_error",
      host,
      code,
      errCode: e?.code ?? null,
      message: scrub(String(e?.message ?? ""), [call.token, call.instanceId]),
    });
    return { ok: false, code };
  }

  if (res.status >= 200 && res.status < 300) {
    let idMessage: string | undefined;
    try {
      const j = JSON.parse(res.body) as { idMessage?: unknown };
      if (typeof j?.idMessage === "string" && j.idMessage.length <= 128) idMessage = j.idMessage;
    } catch {
      // non-JSON success body: nothing to surface
    }
    return { ok: true, idMessage };
  }

  const code: GreenApiFailureCode =
    res.status >= 300 && res.status < 400
      ? "UPSTREAM_REDIRECT"
      : res.status === 401 || res.status === 403
        ? "UPSTREAM_UNAUTHORIZED"
        : res.status === 429
          ? "UPSTREAM_RATE_LIMITED"
          : "UPSTREAM_ERROR";
  logger.warn({
    event: "wa.greenapi.upstream_error",
    host,
    status: res.status,
    code,
    body: scrub(res.body, [call.token, call.instanceId]),
  });
  return { ok: false, code, upstreamStatus: res.status };
}

/** Client-facing message for a failure code. Generic on purpose. */
export function greenApiErrorMessage(code: GreenApiFailureCode): string {
  switch (code) {
    case "GREEN_API_NOT_CONFIGURED":
      return "Green API is not configured for this tenant";
    case "INVALID_GREEN_API_URL":
    case "BLOCKED_DESTINATION":
      return "رابط خدمة Green API غير مسموح — راجع إعدادات واتساب.";
    case "UPSTREAM_UNAUTHORIZED":
      return "رفضت خدمة Green API بيانات الدخول — راجع رقم النسخة والرمز.";
    case "UPSTREAM_RATE_LIMITED":
      return "خدمة Green API مشغولة — حاول بعد دقيقة.";
    case "UPSTREAM_TIMEOUT":
    case "NETWORK_ERROR":
      return "تعذّر الاتصال بخدمة Green API.";
    default:
      return "تعذّر الإرسال عبر Green API.";
  }
}
