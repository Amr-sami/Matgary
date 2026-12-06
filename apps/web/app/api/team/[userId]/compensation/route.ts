import { domainErrorBody, isDomainError } from "@/lib/errors";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/api/auth-helpers";
import {
  createCompensation,
  listCompensationHistory,
} from "@/lib/repo/payroll";
import { logActivity } from "@/lib/repo/activity";
import { getManagedMember } from "@/lib/repo/team";
import { validationErrorResponse } from "@/lib/api/validation";
import { zDecimal, zMoney } from "@/lib/validation/schemas";
import { isUuidParam } from "@/lib/api/id-param";

// SEC-11 / A2-07 — salary data is payroll data: read and write need
// `manage_payroll` (manage_team alone no longer exposes it), the employee
// must be a member of the caller's tenant, and only the owner sets their
// own compensation.

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  // Salary data: manage_payroll ("compensation edits", lib/permissions.ts), not manage_team (audit B6).
  const r = await requirePermission("manage_payroll");
  if (!r.ok) return r.response;
  const { userId } = await params;
  // Malformed id → 404 like an unknown one (a uuid cast error was a 500).
  if (!isUuidParam(userId)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!(await getManagedMember(r.ctx.tenantId, userId))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const history = await listCompensationHistory(r.ctx.tenantId, userId);
  return NextResponse.json({ history });
}

const postSchema = z
  .object({
    payType: z.enum(["fixed", "hourly", "hybrid"]),
    // numeric(12,2): ≤ 2 dp, storage ceiling (no business cap defined).
    baseSalaryMonthly: zMoney().nullable().optional(),
    hourlyRate: zMoney().nullable().optional(),
    // numeric(6,2): decimal hours, ≤ 9999.99 (undefined rule 19 — decimals
    // were always accepted by the server; only the ceiling is new).
    standardMonthlyHours: zDecimal(2, { max: 9999.99 }).nullable().optional(),
    // V1 payroll — flat % commission on attributed revenue + opt-in bonus flag.
    // 0–100; numeric(6,3) keeps 3 decimals, so 3 are accepted.
    commissionRate: zDecimal(3, { min: 0, max: 100 }).optional(),
    commissionBase: z.enum(["gross_sales", "profit_contribution"]).optional(),
    bonusEligible: z.boolean().optional(),
    effectiveFrom: z.string().datetime().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.payType === "fixed" && (v.baseSalaryMonthly ?? 0) <= 0) {
      ctx.addIssue({ code: "custom", path: ["baseSalaryMonthly"], message: "REQUIRED", params: { code: "REQUIRED" } });
    }
    if (v.payType === "hourly" && (v.hourlyRate ?? 0) <= 0) {
      ctx.addIssue({ code: "custom", path: ["hourlyRate"], message: "REQUIRED", params: { code: "REQUIRED" } });
    }
    if (
      v.payType === "hybrid" &&
      ((v.baseSalaryMonthly ?? 0) <= 0 || (v.hourlyRate ?? 0) <= 0)
    ) {
      const path = (v.baseSalaryMonthly ?? 0) <= 0 ? "baseSalaryMonthly" : "hourlyRate";
      ctx.addIssue({ code: "custom", path: [path], message: "REQUIRED", params: { code: "REQUIRED" } });
    }
  });

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  // Salary data: manage_payroll ("compensation edits", lib/permissions.ts), not manage_team (audit B6).
  const r = await requirePermission("manage_payroll");
  if (!r.ok) return r.response;
  const { userId } = await params;
  // Malformed id → 404 like an unknown one (a uuid cast error was a 500).
  if (!isUuidParam(userId)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!(await getManagedMember(r.ctx.tenantId, userId))) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  if (userId === r.ctx.userId && r.ctx.role !== "owner") {
    return NextResponse.json({ error: "CANNOT_SET_OWN_COMPENSATION" }, { status: 403 });
  }
  const body = await req.json().catch(() => null);
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  let row: Awaited<ReturnType<typeof createCompensation>>;
  try {
    row = await createCompensation(r.ctx.tenantId, {
    employeeId: userId,
    payType: parsed.data.payType,
    baseSalaryMonthly: parsed.data.baseSalaryMonthly ?? null,
    hourlyRate: parsed.data.hourlyRate ?? null,
    standardMonthlyHours: parsed.data.standardMonthlyHours ?? null,
    commissionRate: parsed.data.commissionRate,
    commissionBase: parsed.data.commissionBase,
    bonusEligible: parsed.data.bonusEligible,
    effectiveFrom: parsed.data.effectiveFrom
      ? new Date(parsed.data.effectiveFrom)
      : new Date(),
    createdByUserId: r.ctx.userId,
    });
  } catch (err) {
    // SEC-28: a userId outside this tenant → 404 (repo membership check).
    if (isDomainError(err)) return NextResponse.json(domainErrorBody(err), { status: err.httpStatus });
    throw err;
  }
  logActivity({
    tenantId: r.ctx.tenantId,
    actorUserId: r.ctx.userId,
    action: "team.compensation_set",
    category: "team",
    entityType: "user",
    entityId: userId,
    metadata: {
      payType: parsed.data.payType,
      baseSalaryMonthly: parsed.data.baseSalaryMonthly ?? null,
      hourlyRate: parsed.data.hourlyRate ?? null,
      commissionRate: parsed.data.commissionRate ?? 0,
      commissionBase: parsed.data.commissionBase ?? "gross_sales",
      bonusEligible: parsed.data.bonusEligible ?? false,
    },
  });
  return NextResponse.json({ row }, { status: 201 });
}
