import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/api/auth-helpers";
import {
  deleteSupplier,
  getSupplier,
  SupplierConflictError,
  updateSupplier,
} from "@/lib/repo/suppliers";
import { validationErrorResponse } from "@/lib/api/validation";
import { zText } from "@/lib/validation/schemas";
import { isUuidParam } from "@/lib/api/id-param";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const r = await requirePermission("view_suppliers");
  if (!r.ok) return r.response;
  const { id } = await params;
  // Malformed id → 404 like an unknown one (a uuid cast error was a 500).
  if (!isUuidParam(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const data = await getSupplier(r.ctx.tenantId, id);
  if (!data) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ data });
}

const patchSchema = z.object({
  name: zText(120, 1).optional(),
  phone: zText(40).nullable().optional(),
  email: z.string().trim().email().max(120).nullable().optional().or(z.literal("")),
  address: zText(255).nullable().optional(),
  notes: zText(2000).nullable().optional(),
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const r = await requirePermission("manage_suppliers");
  if (!r.ok) return r.response;
  const { id } = await params;
  // Malformed id → 404 like an unknown one (a uuid cast error was a 500).
  if (!isUuidParam(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body = await req.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  const patch = { ...parsed.data };
  if (patch.email === "") patch.email = null;
  await updateSupplier(r.ctx.tenantId, id, patch);
  return NextResponse.json({ ok: true });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const r = await requirePermission("manage_suppliers");
  if (!r.ok) return r.response;
  const { id } = await params;
  // Malformed id → 404 like an unknown one (a uuid cast error was a 500).
  if (!isUuidParam(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    await deleteSupplier(r.ctx.tenantId, id);
  } catch (err) {
    if (err instanceof SupplierConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    throw err;
  }
  return NextResponse.json({ ok: true });
}
