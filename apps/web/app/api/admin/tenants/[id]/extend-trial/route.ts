import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/admin/permissions";
import {
  TenantActionError,
  extendTrial,
} from "@/lib/admin/tenant-actions";
import { clientIpOrNull } from "@/lib/request-ip";
import { validationErrorResponse } from "@/lib/api/validation";
import { zInt, zText } from "@/lib/validation/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  days: zInt({ min: 1, max: 90 }),
  reason: zText(500).nullable().optional(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  // Either role can extend a trial.
  const r = await requirePermission("tenant.extend_trial");
  if (!r.ok) return r.response;

  const { id } = await params;
  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }

  try {
    const result = await extendTrial(
      r.session.adminId,
      id,
      parsed.data.days,
      parsed.data.reason ?? null,
      {
        ip: clientIpOrNull(req),
        userAgent: req.headers.get("user-agent"),
      },
    );
    return NextResponse.json({
      ok: true,
      newTrialEndsAt: result.newTrialEndsAt.toISOString(),
    });
  } catch (err) {
    if (err instanceof TenantActionError) {
      return NextResponse.json({ error: err.code }, { status: err.status });
    }
    throw err;
  }
}
