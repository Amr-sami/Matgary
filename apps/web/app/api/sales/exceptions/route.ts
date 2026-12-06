import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/api/auth-helpers";
import { validationErrorResponse } from "@/lib/api/validation";
import { zInt } from "@/lib/validation/schemas";
import { listSaleExceptions, SALE_EXCEPTION_KINDS } from "@/lib/repo/sale-exceptions";
import type { SaleExceptionKind } from "@/lib/sales/exceptions";

// Owner view of the append-only sale-exception trail (SEC-06, second review
// M-1 / M-2). Same gate as the activity log (view_activity_log: owner-only by
// default); the rows carry list prices and discounts, never cost.
const querySchema = z.object({
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  before: z.string().datetime().optional(),
  kind: z.enum(SALE_EXCEPTION_KINDS as [SaleExceptionKind, ...SaleExceptionKind[]]).optional(),
  actor: z.string().uuid().optional(),
  limit: zInt({ min: 1, max: 200 }).optional(),
});

export async function GET(req: NextRequest) {
  const r = await requirePermission("view_activity_log");
  if (!r.ok) return r.response;
  const params = Object.fromEntries(req.nextUrl.searchParams.entries());
  const parsed = querySchema.safeParse(params);
  if (!parsed.success) return validationErrorResponse(parsed.error, req);
  const q = parsed.data;
  const rows = await listSaleExceptions(r.ctx.tenantId, {
    from: q.from ? new Date(q.from) : undefined,
    to: q.to ? new Date(q.to) : undefined,
    before: q.before ? new Date(q.before) : undefined,
    kind: q.kind,
    actorUserId: q.actor,
    limit: q.limit,
  });
  return NextResponse.json({ rows });
}
