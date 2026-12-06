import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { forbidDuringImpersonation, requirePermission } from "@/lib/api/auth-helpers";
import { renameStoreHandle, TeamConflictError } from "@/lib/repo/team";
import { validationErrorResponse } from "@/lib/api/validation";
import { zText } from "@/lib/validation/schemas";

const schema = z.object({
  handle: zText(40, 2)
    .regex(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/i),
});

export async function POST(req: NextRequest) {
  // Renaming the handle changes every staff login — gate as owner-only via
  // the manage_team permission (which only owners hold by default).
  const r = await requirePermission("manage_team");
  if (!r.ok) return r.response;
  // SEC-21 — never from an impersonation session.
  const imp = await forbidDuringImpersonation();
  if (imp) return imp;
  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  try {
    await renameStoreHandle(r.ctx.tenantId, parsed.data.handle);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof TeamConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    throw err;
  }
}
