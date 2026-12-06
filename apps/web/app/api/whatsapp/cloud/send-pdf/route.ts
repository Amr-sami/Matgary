// POST /api/whatsapp/cloud/send-pdf
//
// Wraps lib/whatsapp/outbound:sendOutboundDocument. Same async-by-default
// contract as /send: API persists wa_messages, enqueues a BullMQ job
// when Redis is available, falls back to inline media-upload + send when
// not.

import { NextResponse } from "next/server";
import { z } from "zod";
import { receiptInvoiceSchema } from "@/lib/whatsapp/receipt-invoice";
import { type PdfInvoiceData } from "@/lib/pdfReceipt";
import { requirePermissionWithBranch } from "@/lib/api/auth-helpers";
import { rateLimit } from "@/lib/ratelimit";
import { sendOutboundDocument } from "@/lib/whatsapp/outbound";
import { fieldErrorBody, validationBody } from "@/lib/api/validation-response";
import { zText } from "@/lib/validation/schemas";

export const runtime = "nodejs";

const WA_LIMIT = 30;
const WA_WINDOW_SEC = 60;

const schema = z.object({
  phone: zText(40, 1),
  caption: zText(2000).optional().default(""),
  // Malformed receipt → 400 (was a 500 from the PDF renderer).
  invoice: receiptInvoiceSchema,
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
  if (!parsed.success || !parsed.data.invoice) {
    return NextResponse.json(
      {
        ok: false,
        ...(parsed.success
          ? fieldErrorBody([{ path: "invoice", code: "REQUIRED" }], req)
          : validationBody(parsed.error, req)),
      },
      { status: 400 },
    );
  }

  const result = await sendOutboundDocument({
    tenantId: auth.ctx.tenantId,
    branchId: auth.ctx.branchId,
    phone: parsed.data.phone,
    caption: parsed.data.caption || null,
    invoice: parsed.data.invoice as PdfInvoiceData,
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
