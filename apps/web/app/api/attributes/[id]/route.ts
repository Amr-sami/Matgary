import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermissionAudited } from "@/lib/api/auth-helpers";
import { deleteAttribute, updateAttribute } from "@/lib/repo/catalog-admin";
import { validationErrorResponse } from "@/lib/api/validation";
import { zInt, zText } from "@/lib/validation/schemas";

const patchSchema = z.object({
  label: zText(80, 1).optional(),
  position: zInt().optional(),
  required: z.boolean().optional(),
});

// C20 class — a non-uuid id made Postgres refuse the cast (500) and an unknown
// uuid was a silent 200 {ok:true}. The mutators report whether a row matched.
const idSchema = z.string().uuid();
const notFound = () => NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const r = await requirePermissionAudited("manage_catalog");
  if (!r.ok) return r.response;
  const { id } = await params;
  if (!idSchema.safeParse(id).success) return notFound();
  const body = await req.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  if (!(await updateAttribute(r.ctx.tenantId, id, parsed.data))) return notFound();
  return NextResponse.json({ ok: true });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const r = await requirePermissionAudited("manage_catalog");
  if (!r.ok) return r.response;
  const { id } = await params;
  if (!idSchema.safeParse(id).success) return notFound();
  if (!(await deleteAttribute(r.ctx.tenantId, id))) return notFound();
  return NextResponse.json({ ok: true });
}
