// POST /api/whatsapp/cloud/send-template
//
// Sends a Meta-approved message template. Bypasses the 24h customer
// service window — that's the whole point of templates. Caller supplies:
//   { phone, templateName, language, components[] }
// components[] is the Cloud-API shape: array of { type:'header'|'body'|
// 'footer'|'button', parameters?[], sub_type?, index? }. We don't
// validate parameter counts against the cached template — Meta will
// reject mismatches with a clear error which surfaces in failureReason.

import { NextResponse } from "next/server";
import { z } from "zod";
import { requirePermissionWithBranch } from "@/lib/api/auth-helpers";
import { rateLimit } from "@/lib/ratelimit";
import { sendOutboundTemplate } from "@/lib/whatsapp/outbound";
import { validationBody } from "@/lib/api/validation-response";
import { zInt, zText } from "@/lib/validation/schemas";

export const runtime = "nodejs";

const WA_LIMIT = 30;
const WA_WINDOW_SEC = 60;

const componentSchema = z.object({
  type: z.enum(["header", "body", "footer", "button"]),
  sub_type: z.enum(["quick_reply", "url", "copy_code", "flow"]).optional(),
  index: zInt({ max: 9 }).optional(),
  parameters: z.array(z.record(z.string(), z.unknown())).optional(),
});

const schema = z.object({
  phone: zText(40, 1),
  templateName: zText(120, 1),
  language: zText(20, 2),
  components: z.array(componentSchema).max(20).default([]),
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

  const result = await sendOutboundTemplate({
    tenantId: auth.ctx.tenantId,
    branchId: auth.ctx.branchId,
    phone: parsed.data.phone,
    templateName: parsed.data.templateName,
    language: parsed.data.language,
    components: parsed.data.components,
  });

  if (!result.ok && result.status === "failed" && !result.metaMessageId) {
    const status =
      result.metaStatus === 409
        ? 409
        : result.metaStatus === 400
          ? 400
          : 502;
    return NextResponse.json(
      {
        ok: false,
        error: result.error,
        clientMessageId: result.clientMessageId || undefined,
        status: result.status,
      },
      { status },
    );
  }

  return NextResponse.json({
    ok: true,
    clientMessageId: result.clientMessageId,
    status: result.status,
    idMessage: result.metaMessageId,
  });
}
