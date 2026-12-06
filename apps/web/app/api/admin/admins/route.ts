import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/admin/permissions";
import { AdminMgmtError, addAdmin, listAdmins } from "@/lib/admin/admins";
import { clientIpOrNull } from "@/lib/request-ip";
import { validationErrorResponse } from "@/lib/api/validation";
import { zText } from "@/lib/validation/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const r = await requirePermission("admin.manage");
  if (!r.ok) return r.response;
  const data = await listAdmins(r.session.adminId);
  return NextResponse.json({ data });
}

const createSchema = z.object({
  email: z.string().trim().email().max(200),
  displayName: zText(80, 1),
  role: z.enum(["super_admin", "ops_admin", "it_admin"]),
});

export async function POST(req: NextRequest) {
  const r = await requirePermission("admin.manage");
  if (!r.ok) return r.response;
  const body = await req.json().catch(() => null);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  try {
    const created = await addAdmin(
      r.session.adminId,
      parsed.data,
      { ip: clientIpOrNull(req), userAgent: req.headers.get("user-agent") },
    );
    return NextResponse.json(
      { id: created.id, tempPassword: created.tempPassword },
      { status: 201 },
    );
  } catch (err) {
    if (err instanceof AdminMgmtError) {
      return NextResponse.json({ error: err.code }, { status: err.status });
    }
    throw err;
  }
}
