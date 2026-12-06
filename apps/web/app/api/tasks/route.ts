import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  requireTenant,
  requireTenantWithBranch,
} from "@/lib/api/auth-helpers";
import { resolveBranchFilter } from "@/lib/api/branch-context";
import { can } from "@/lib/permissions";
import {
  createTask,
  listTasks,
  TaskConflictError,
} from "@/lib/repo/tasks";
import { validationErrorResponse } from "@/lib/api/validation";
import { zText } from "@/lib/validation/schemas";

export async function GET(req: NextRequest) {
  const r = await requireTenant();
  if (!r.ok) return r.response;
  const filter = await resolveBranchFilter(
    r.ctx,
    req.nextUrl.searchParams.get("branchId"),
  );
  if (!filter.ok) {
    return NextResponse.json({ error: filter.error }, { status: filter.status });
  }
  const isManager = can(r.ctx, "manage_tasks");
  const data = await listTasks(r.ctx.tenantId, {
    onlyForUserId: isManager ? undefined : r.ctx.userId,
    branchId: filter.branchId,
  });
  return NextResponse.json({ data, branchId: filter.branchId });
}

const createSchema = z.object({
  title: zText(200, 1),
  description: zText(2000).nullable().optional(),
  assignedToUserId: z.string().uuid().nullable().optional(),
  priority: z.enum(["low", "normal", "high"]).optional(),
  dueDate: z.string().datetime().nullable().optional(),
});

export async function POST(req: NextRequest) {
  const r = await requireTenantWithBranch();
  if (!r.ok) return r.response;
  if (!can(r.ctx, "manage_tasks")) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const body = await req.json().catch(() => null);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  try {
    const result = await createTask(
      r.ctx.tenantId,
      r.ctx.branchId,
      r.ctx.userId,
      {
        title: parsed.data.title,
        description: parsed.data.description ?? null,
        assignedToUserId: parsed.data.assignedToUserId ?? null,
        priority: parsed.data.priority,
        dueDate: parsed.data.dueDate ? new Date(parsed.data.dueDate) : null,
      },
    );
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof TaskConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    throw err;
  }
}
