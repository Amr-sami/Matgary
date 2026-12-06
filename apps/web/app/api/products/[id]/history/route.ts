import { NextRequest, NextResponse } from "next/server";
import { fieldErrorResponse } from "@/lib/api/validation-response";
import { z } from "zod";
import { requireTenant } from "@/lib/api/auth-helpers";
import { listProductHistory } from "@/lib/repo/catalog";

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const r = await requireTenant();
  if (!r.ok) return r.response;
  const { id } = await params;
  // C20 class (second-review PoC): a non-uuid id made Postgres refuse the
  // cast → 500. A malformed id is a 400 under the shared contract.
  if (!z.string().uuid().safeParse(id).success) {
    return fieldErrorResponse([{ path: "id", code: "INVALID_VALUE" }], req);
  }
  const data = await listProductHistory(r.ctx.tenantId, id);
  return NextResponse.json({ data });
}
