import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * EasyKash Direct Pay (hosted) — https://easykash.gitbook.io/easykash-apis-documentation
 *
 * Flow:
 *   1. createEasyKashPayment() → POST /api/directpayv1/pay with the plan total
 *      and our `customerReference`; EasyKash answers with a hosted payment
 *      URL the owner is sent to (card, wallet, Fawry, Aman, Meeza, …: the
 *      options ticked in EasyKash → Integration Settings).
 *   2. EasyKash calls our Callback URL (/api/billing/easykash/callback) when
 *      the payment is PAID. The payload is signed: HMAC-SHA512, hex, over
 *      ProductCode + Amount + ProductType + PaymentMethod + status +
 *      easykashRef + customerReference, keyed with the HMAC Secret Key.
 *   3. The owner's browser comes back to `redirectUrl` with ?status=… — for
 *      display only; the callback (or inquireEasyKash) is the source of truth.
 *
 * Env (Integration Settings in the EasyKash seller dashboard):
 *   EASYKASH_API_KEY      — sent raw in the `authorization` header
 *   EASYKASH_HMAC_SECRET  — verifies callbacks; until EasyKash issues it,
 *                           each callback is confirmed with the inquiry API
 *   EASYKASH_BASE_URL     — optional, default https://back.easykash.net
 */

const DEFAULT_BASE = "https://back.easykash.net";

function baseUrl(): string {
  return (process.env.EASYKASH_BASE_URL || DEFAULT_BASE).replace(/\/+$/, "");
}

/** Checkout needs only the API key. Without an HMAC secret, callbacks are
 *  confirmed by asking EasyKash directly (inquireEasyKash) instead. */
export function isEasyKashConfigured(): boolean {
  return Boolean(process.env.EASYKASH_API_KEY);
}

export function hasEasyKashHmacSecret(): boolean {
  return Boolean(process.env.EASYKASH_HMAC_SECRET);
}

/** Our reference for one checkout attempt: tenant, plan and a timestamp. */
export function buildCustomerReference(tenantId: string, planKey: string, now = Date.now()): string {
  return `${tenantId}_${planKey}_${now}`;
}

export function parseCustomerReference(ref: string): { tenantId: string; planKey: string } | null {
  const m = /^([0-9a-f-]{36})_([a-z0-9]+)_(\d+)$/i.exec(ref ?? "");
  return m ? { tenantId: m[1], planKey: m[2] } : null;
}

export type EasyKashCreateResult =
  | { ok: true; redirectUrl: string; customerReference: string }
  | { ok: false; error: { kind: "not_configured" | "http" | "bad_response"; status?: number; detail?: string } };

export async function createEasyKashPayment(input: {
  amountEgp: number;
  customerReference: string;
  name: string;
  email: string;
  mobile: string;
  /** Where the owner lands after paying. */
  redirectUrl: string;
}): Promise<EasyKashCreateResult> {
  const apiKey = process.env.EASYKASH_API_KEY;
  if (!apiKey) return { ok: false, error: { kind: "not_configured" } };

  let res: Response;
  try {
    res = await fetch(`${baseUrl()}/api/directpayv1/pay`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: apiKey },
      body: JSON.stringify({
        amount: input.amountEgp,
        currency: "EGP",
        // paymentOptions omitted → every option enabled on the EasyKash account.
        cashExpiry: 48,
        name: input.name,
        email: input.email,
        mobile: input.mobile,
        redirectUrl: input.redirectUrl,
        customerReference: input.customerReference,
      }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    return { ok: false, error: { kind: "http", detail: err instanceof Error ? err.message : String(err) } };
  }

  const text = await res.text();
  if (!res.ok) {
    return { ok: false, error: { kind: "http", status: res.status, detail: text.slice(0, 300) } };
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, error: { kind: "bad_response", detail: text.slice(0, 300) } };
  }
  const url = (json as { redirectUrl?: unknown }).redirectUrl;
  if (typeof url !== "string" || !/^https:\/\//.test(url)) {
    return { ok: false, error: { kind: "bad_response", detail: text.slice(0, 300) } };
  }
  return { ok: true, redirectUrl: url, customerReference: input.customerReference };
}

export interface EasyKashCallback {
  ProductCode?: string;
  PaymentMethod?: string;
  ProductType?: string;
  Amount?: string;
  BuyerEmail?: string;
  BuyerMobile?: string;
  BuyerName?: string;
  Timestamp?: string;
  status?: string;
  voucher?: string;
  easykashRef?: string;
  VoucherData?: string;
  customerReference?: string;
  signatureHash?: string;
}

/** HMAC-SHA512 over the seven documented fields, constant-time compared. */
export function verifyEasyKashSignature(payload: EasyKashCallback, secret = process.env.EASYKASH_HMAC_SECRET): boolean {
  if (!secret || typeof payload.signatureHash !== "string") return false;
  const data = [
    payload.ProductCode,
    payload.Amount,
    payload.ProductType,
    payload.PaymentMethod,
    payload.status,
    payload.easykashRef,
    payload.customerReference,
  ]
    .map((v) => (v === undefined || v === null ? "" : String(v)))
    .join("");
  const expected = createHmac("sha512", secret).update(data).digest("hex");
  const given = payload.signatureHash.toLowerCase();
  if (given.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(expected), Buffer.from(given));
}

/**
 * M-5: a provider reference is usable as an id only when it is a non-blank
 * string (or a finite number). Missing, null, "" or whitespace → undefined,
 * so callers fall back to their own unique reference instead of minting the
 * same empty id ("easykash:") for every payment.
 */
export function cleanProviderRef(v: unknown): string | undefined {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  if (!t || t.length > 200) return undefined;
  return t;
}

/** Server-side status check by our reference (POST /api/cash-api/inquire). */
export async function inquireEasyKash(
  customerReference: string,
): Promise<{ status: string; amount: number; easykashRef: string | undefined; paymentMethod: string } | null> {
  const apiKey = process.env.EASYKASH_API_KEY;
  if (!apiKey) return null;
  try {
    const res = await fetch(`${baseUrl()}/api/cash-api/inquire`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: apiKey },
      body: JSON.stringify({ customerReference }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as Record<string, unknown>;
    return {
      status: String(j.status ?? ""),
      amount: Number(j.Amount ?? 0),
      easykashRef: cleanProviderRef(j.easykashRef),
      paymentMethod: String(j.PaymentMethod ?? ""),
    };
  } catch {
    return null;
  }
}
