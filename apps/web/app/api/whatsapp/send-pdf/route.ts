import { NextResponse } from "next/server";
import { tenantPdfLogo } from "@/lib/pdfLogo";
import { z } from "zod";
import { receiptInvoiceSchema } from "@/lib/whatsapp/receipt-invoice";
import { normalizePhone } from "@/lib/settings";
import { generateReceiptPdf, type PdfInvoiceData } from "@/lib/pdfReceipt";
import { receiptFilename } from "@matgary/domain/receipt/filename";
import { requirePermissionWithBranch } from "@/lib/api/auth-helpers";
import { getGreenApiCredentials } from "@/lib/repo/settings";
import { rateLimit } from "@/lib/ratelimit";
import { logger } from "@/lib/logger";
import { greenApiErrorMessage, greenApiPost } from "@/lib/whatsapp/green-api";
import { fieldErrorBody, validationBody } from "@/lib/api/validation-response";
import { zText } from "@/lib/validation/schemas";

export const runtime = "nodejs";

// Same per-tenant cap as /api/whatsapp/send; both share the same Green API
// quota so they share the same scope key.
const WA_LIMIT = 30;
const WA_WINDOW_SEC = 60;

// Loose schema for the invoice payload — pdfReceipt validates the actual shape
// at render time. We just want to refuse missing fields up front.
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

  const invoice = parsed.data.invoice as PdfInvoiceData;
  let pdfBytes: Uint8Array;
  try {
    pdfBytes = await generateReceiptPdf(
      invoice,
      await tenantPdfLogo(auth.ctx.tenantId, auth.ctx.branchId),
    );
  } catch (err) {
    logger.error({ event: "wa.send_pdf.render_failed", err });
    return NextResponse.json(
      { ok: false, code: "PDF_GENERATION_FAILED", error: "PDF generation failed" },
      { status: 500 },
    );
  }

  const fileName = receiptFilename({
    invoiceId: invoice.invoiceId,
    saleDate: invoice.saleDate,
    referencePrefix: invoice.referencePrefix,
  });
  const chatId = `${normalized}@c.us`;

  const form = new FormData();
  form.append("chatId", chatId);
  if (parsed.data.caption) form.append("caption", parsed.data.caption);
  form.append("fileName", fileName);
  const blob = new Blob([pdfBytes as unknown as BlobPart], { type: "application/pdf" });
  form.append("file", blob, fileName);
  // Serialise the multipart body (and its boundary) without sending it.
  const encoded = new Response(form);
  const contentType = encoded.headers.get("content-type") ?? "multipart/form-data";
  const body = new Uint8Array(await encoded.arrayBuffer());

  // SEC-03: see /api/whatsapp/send — validated host, connect-time address
  // check, no redirects, no upstream text in the response.
  const result = await greenApiPost({
    baseUrl: creds.url,
    instanceId: creds.instanceId,
    token: creds.token,
    method: "sendFileByUpload",
    body,
    contentType,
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
