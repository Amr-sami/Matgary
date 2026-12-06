// POST /api/returns/batch — return several lines of an invoice at once
// ("these items" or "the whole invoice"). One transaction: every line is
// capped at sold − already returned, and any failure rolls the whole return
// back (lib/repo/operations recordReturns). Same permission as POST /api/returns.

import { publicErrorMessage } from "@/lib/api/safe-error";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermissionAudited } from "@/lib/api/auth-helpers";
import { domainErrorBody, isDomainError } from "@/lib/errors";
import { fanoutEvent } from "@/lib/notifications/dispatch";
import { recordReturns } from "@/lib/repo/operations";
import { validationErrorResponse } from "@/lib/api/validation";
import { zInt, zText } from "@/lib/validation/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  items: z
    .array(
      z.object({
        saleId: z.string().uuid(),
        productId: z.string().uuid(),
        returnedQuantity: zInt({ min: 1 }),
      }),
    )
    .min(1)
    .max(100)
    .refine((items) => new Set(items.map((i) => i.saleId)).size === items.length, "duplicate line"),
  reason: zText(500),
});

export async function POST(req: NextRequest) {
  const r = await requirePermissionAudited("manage_returns");
  if (!r.ok) return r.response;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  try {
    const result = await recordReturns(r.ctx.tenantId, parsed.data.items, parsed.data.reason);
    void fanoutEvent(r.ctx.tenantId, null, "return.recorded", {
      returnId: result.returnIds[0]!,
      invoiceId: null,
      amountEgp: null,
      actorUserId: r.ctx.userId,
      link: `/returns`,
    });
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (isDomainError(err)) return NextResponse.json(domainErrorBody(err), { status: err.httpStatus });
    return NextResponse.json({ error: publicErrorMessage(err, "خطأ", "returns.batch.failed") }, { status: 400 });
  }
}
