import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  requirePermissionWithBranch,
  requireTenant,
} from "@/lib/api/auth-helpers";
import { listAttributesForCategory } from "@/lib/repo/catalog";
import { addAttribute } from "@/lib/repo/catalog-admin";
import { validationErrorResponse } from "@/lib/api/validation";
import { zInt, zText } from "@/lib/validation/schemas";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const r = await requireTenant();
  if (!r.ok) return r.response;
  const { id } = await params;
  const data = await listAttributesForCategory(r.ctx.tenantId, id);
  return NextResponse.json({ data });
}

const createSchema = z.object({
  key: z
    .string()
    .min(1)
    .max(40)
    .regex(/^[a-z0-9_-]+$/),
  label: zText(80, 1),
  position: zInt().optional(),
  required: z.boolean().optional(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const r = await requirePermissionWithBranch("manage_catalog");
  if (!r.ok) return r.response;
  const { id } = await params;
  const body = await req.json().catch(() => null);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  const result = await addAttribute(r.ctx.tenantId, r.ctx.branchId, {
    categoryId: id,
    ...parsed.data,
  });
  return NextResponse.json(result, { status: 201 });
}
