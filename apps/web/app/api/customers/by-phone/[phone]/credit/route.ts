import { publicErrorMessage } from "@/lib/api/safe-error";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireTenantWithBranch } from "@/lib/api/auth-helpers";
import { grantCredit } from "@/lib/repo/loyalty";
import { logActivity } from "@/lib/repo/activity";
import { normalizeEgyptPhone } from "@/lib/validators/egypt";
import { isDomainError } from "@/lib/errors";
import { validationErrorResponse } from "@/lib/api/validation";
import { zText } from "@/lib/validation/schemas";
import { zSignedMoneyNonZero } from "@/lib/validation/request-rules";

export const runtime = "nodejs";

const schema = z.object({
  /** Signed amount in EGP. Positive = grant, negative = deduct. */
  //  ≤ 2 decimals, within ± the numeric(12,2) ceiling, never 0.
  amountEgp: zSignedMoneyNonZero(),
  /** Required free-form note explaining why — surfaces in the wallet
   *  history so the owner can answer "why did Ahmed get 50 EGP?". */
  reason: zText(500, 2),
  /** Optional name to seed the wallet's customerName field if absent. */
  customerName: zText(120).optional(),
});

/**
 * Owner-only manual credit grant / deduction. Refused for staff —
 * adjusting customer credit is a financial action that should sit
 * with the owner.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ phone: string }> },
) {
  const r = await requireTenantWithBranch();
  if (!r.ok) return r.response;
  if (r.ctx.role !== "owner") {
    return NextResponse.json(
      { error: "العملية متاحة لصاحب المتجر فقط." },
      { status: 403 },
    );
  }

  const { phone } = await params;
  const normalised = normalizeEgyptPhone(phone);
  if (!normalised) {
    return NextResponse.json({ error: "INVALID_PHONE" }, { status: 400 });
  }

  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }

  try {
    const result = await grantCredit(
      r.ctx.tenantId,
      r.ctx.branchId,
      normalised,
      parsed.data.amountEgp,
      {
        customerName: parsed.data.customerName ?? null,
        actorUserId: r.ctx.userId,
        reason: parsed.data.reason,
      },
    );
    logActivity({
      tenantId: r.ctx.tenantId,
      actorUserId: r.ctx.userId,
      action:
        parsed.data.amountEgp >= 0 ? "loyalty.credit_grant" : "loyalty.credit_deduct",
      category: "settings",
      branchId: r.ctx.branchId,
      metadata: {
        customerPhone: normalised,
        amountEgp: parsed.data.amountEgp,
        reason: parsed.data.reason,
        newCreditBalance: result.credit,
      },
    });
    return NextResponse.json(result);
  } catch (err) {
    // A short balance is a typed LOYALTY_BALANCE_SHORT; keep showing the
    // owner the same Arabic sentence as before.
    if (isDomainError(err)) {
      const msg = typeof err.detail?.message === "string" ? err.detail.message : err.code;
      return NextResponse.json({ error: msg, code: err.code }, { status: 400 });
    }
    return NextResponse.json(
      { error: publicErrorMessage(err, "خطأ", "customers.credit.failed") },
      { status: 400 },
    );
  }
}
