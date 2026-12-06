import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermissionWithBranch } from "@/lib/api/auth-helpers";
import { addAttributeValue } from "@/lib/repo/catalog-admin";
import { validationErrorResponse } from "@/lib/api/validation";
import { zInt, zText } from "@/lib/validation/schemas";

const schema = z.object({
  key: z
    .string()
    .min(1)
    .max(40)
    .regex(/^[a-z0-9_-]+$/),
  label: zText(80, 1),
  position: zInt().optional(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const r = await requirePermissionWithBranch("manage_catalog");
  if (!r.ok) return r.response;
  const { id } = await params;
  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  const result = await addAttributeValue(r.ctx.tenantId, r.ctx.branchId, id, parsed.data);
  if (!result) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  return NextResponse.json(result, { status: 201 });
}
