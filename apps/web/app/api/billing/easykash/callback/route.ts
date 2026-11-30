import { NextRequest, NextResponse } from "next/server";

import type { EasyKashCallback } from "@/lib/payments/easykash";
import { processEasyKashPayment } from "@/lib/payments/easykash-settle";

/**
 * EasyKash Callback URL (set it in EasyKash → Integration Settings):
 *   https://<your-domain>/api/billing/easykash/callback
 *
 * EasyKash's docs show a JSON body; the onboarding notes say the URL must
 * also answer GET — so both are accepted, with the same fields either as a
 * JSON body or as query parameters. Nothing is trusted until the
 * HMAC-SHA512 `signatureHash` checks out against EASYKASH_HMAC_SECRET — or,
 * while no secret is issued, until EasyKash's inquiry API confirms the
 * payment (lib/payments/easykash-settle.ts).
 *
 * Public (middleware PUBLIC_PATHS): EasyKash calls without our session.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FIELDS = [
  "ProductCode",
  "PaymentMethod",
  "ProductType",
  "Amount",
  "BuyerEmail",
  "BuyerMobile",
  "BuyerName",
  "Timestamp",
  "status",
  "voucher",
  "easykashRef",
  "VoucherData",
  "customerReference",
  "signatureHash",
] as const;

function fromQuery(req: NextRequest): EasyKashCallback {
  const out: Record<string, string> = {};
  for (const f of FIELDS) {
    const v = req.nextUrl.searchParams.get(f);
    if (v !== null) out[f] = v;
  }
  return out as EasyKashCallback;
}

export async function GET(req: NextRequest) {
  const payload = fromQuery(req);
  // A bare GET (EasyKash's URL check, or someone opening the link) → 200.
  if (!payload.signatureHash) return NextResponse.json({ ok: true });
  return handle(payload);
}

export async function POST(req: NextRequest) {
  let payload: EasyKashCallback;
  try {
    const body = (await req.json()) as Record<string, unknown>;
    payload = Object.fromEntries(
      Object.entries(body).map(([k, v]) => [k, v === null || v === undefined ? v : String(v)]),
    ) as EasyKashCallback;
  } catch {
    payload = fromQuery(req);
  }
  return handle(payload);
}

async function handle(payload: EasyKashCallback): Promise<NextResponse> {
  const out = await processEasyKashPayment(payload);
  return NextResponse.json(
    out.kind === "rejected" ? { ok: false, error: out.reason } : { ok: true, ...(out.kind === "ignored" ? { ignored: true } : {}) },
    { status: out.status },
  );
}
