import { NextResponse } from "next/server";
import { z } from "zod";
import { normalizePhone } from "@/lib/settings";
import { requirePermissionWithBranch } from "@/lib/api/auth-helpers";
import { getGreenApiCredentials } from "@/lib/repo/settings";
import { rateLimit } from "@/lib/ratelimit";
import { greenApiErrorMessage, greenApiPost } from "@/lib/whatsapp/green-api";
import { validationBody } from "@/lib/api/validation-response";
import { zText } from "@/lib/validation/schemas";

export const runtime = "nodejs";

// Per-tenant: 30 messages / minute. Plenty for a busy POS, far below any
// realistic Green API rate that would hurt the quota.
const WA_LIMIT = 30;
const WA_WINDOW_SEC = 60;

const schema = z.object({
  phone: zText(40, 1),
  message: zText(4000, 1),
});

export async function POST(req: Request) {
  // Whoever may ring a sale (POST /api/sales, /api/sales/cart) may send its
  // receipt: the web POS calls this from the cashier's till. A deliberate
  // deviation from doc 14 §3.1 C5's "every /api/whatsapp/* write ->
  // manage_whatsapp", which would break receipt sending for every default
  // staff row. Audit mode until PERMISSION_ENFORCE_WRITES=1.
  const auth = await requirePermissionWithBranch("record_sales");
  if (!auth.ok) return auth.response;

  const limit = await rateLimit("wa.send", auth.ctx.tenantId, {
    limit: WA_LIMIT,
    windowSec: WA_WINDOW_SEC,
  });
  if (!limit.ok) {
    return NextResponse.json(
      { ok: false, error: "حاول بعد دقيقة — تم تجاوز حد الإرسال." },
      { status: 429 },
    );
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, ...validationBody(parsed.error, req) },
      { status: 400 },
    );
  }

  // Server-side credential lookup — never trust the client to provide them.
  // Multi-store: each branch has its own Green API instance.
  const creds = await getGreenApiCredentials(auth.ctx.tenantId, auth.ctx.branchId);
  if (!creds.enabled || !creds.instanceId || !creds.token) {
    return NextResponse.json(
      { ok: false, error: "Green API is not configured for this tenant" },
      { status: 409 },
    );
  }

  const normalized = normalizePhone(parsed.data.phone);
  if (!normalized) {
    return NextResponse.json({ ok: false, error: "Invalid phone number" }, { status: 400 });
  }

  const chatId = `${normalized}@c.us`;
  const bodyString = JSON.stringify({ chatId, message: parsed.data.message });

  // SEC-03: the base URL is tenant-supplied. greenApiPost re-validates it
  // against the Green API host allow-list, refuses non-public addresses at
  // connect time, never follows redirects and never hands back upstream text.
  const result = await greenApiPost({
    baseUrl: creds.url,
    instanceId: creds.instanceId,
    token: creds.token,
    method: "sendMessage",
    body: new TextEncoder().encode(bodyString),
    contentType: "application/json; charset=utf-8",
  });
  if (!result.ok) {
    return NextResponse.json(
      {
        ok: false,
        code: result.code,
        error: greenApiErrorMessage(result.code),
        ...(result.upstreamStatus ? { status: result.upstreamStatus } : {}),
      },
      { status: 502 },
    );
  }
  return NextResponse.json({ ok: true, idMessage: result.idMessage });
}
