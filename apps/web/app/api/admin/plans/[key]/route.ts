import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/admin/permissions";
import { PlanActionError, patchPlan } from "@/lib/admin/plans";
import { clientIpOrNull } from "@/lib/request-ip";
import { legacyCodeValidationResponse } from "@/lib/api/validation-response";
import { zInt, zText } from "@/lib/validation/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  labelAr: zText(80, 1).optional(),
  labelEn: zText(80, 1).optional(),
  taglineAr: zText(200, 1).optional(),
  taglineEn: zText(200, 1).optional(),
  monthlyEgp: zInt({ max: 99999 }).optional(),
  purchasable: z.boolean().optional(),
  featuresAr: z.array(zText(200, 1)).max(15).optional(),
  featuresEn: z.array(zText(200, 1)).max(15).optional(),
  sortOrder: zInt({ max: 999 }).optional(),
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ key: string }> },
) {
  const r = await requirePermission("plan.update");
  if (!r.ok) return r.response;
  const { key } = await params;
  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    // The editor already maps INVALID_PRICE (PlansEditorClient): a bad
    // monthlyEgp keeps that code; every other field gets VALIDATION_ERROR.
    // Both carry message + fields.
    const priceIssue = parsed.error.issues.some((i) => i.path[0] === "monthlyEgp");
    return legacyCodeValidationResponse(priceIssue ? "INVALID_PRICE" : "VALIDATION_ERROR", parsed.error, req);
  }
  try {
    const updated = await patchPlan({
      adminId: r.session.adminId,
      key,
      patch: parsed.data,
      ifMatch: req.headers.get("if-match"),
      meta: { ip: clientIpOrNull(req), userAgent: req.headers.get("user-agent") },
    });
    return NextResponse.json({ plan: updated });
  } catch (err) {
    if (err instanceof PlanActionError) {
      return NextResponse.json({ error: err.code }, { status: err.status });
    }
    throw err;
  }
}
