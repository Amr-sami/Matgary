import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/api/auth-helpers";
import { resetMemberPassword, TeamConflictError } from "@/lib/repo/team";
import { logActivity } from "@/lib/repo/activity";
import { rateLimit } from "@/lib/ratelimit";
import { validationErrorResponse } from "@/lib/api/validation";
import { isUuidParam } from "@/lib/api/id-param";

// Manager flow — looser than self-change but still bounded so a compromised
// owner session can't fan a password rewrite out across the whole team.
const PWD_RESET_LIMIT = 10;
const PWD_RESET_WINDOW_SEC = 60 * 60;

const schema = z.object({ newPassword: z.string().min(8).max(128) });

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  const r = await requirePermission("manage_team");
  if (!r.ok) return r.response;
  // SEC-11 — resetting someone's password is taking over their account:
  // owner only.
  if (r.ctx.role !== "owner") {
    return NextResponse.json({ error: "OWNER_ONLY" }, { status: 403 });
  }
  const { userId } = await params;
  // Malformed id → 404 like an unknown one (a uuid cast error was a 500).
  if (!isUuidParam(userId)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  const limit = await rateLimit("pwd.reset", r.ctx.userId, {
    limit: PWD_RESET_LIMIT,
    windowSec: PWD_RESET_WINDOW_SEC,
    failClosed: true,
  });
  if (!limit.ok) {
    return NextResponse.json(
      { error: "محاولات كثيرة. حاول لاحقاً." },
      { status: 429 },
    );
  }
  try {
    // Revokes every session of that account on both transports (SEC-14).
    await resetMemberPassword(r.ctx.tenantId, userId, parsed.data.newPassword);
    logActivity({
      tenantId: r.ctx.tenantId,
      actorUserId: r.ctx.userId,
      action: "team.password_reset",
      category: "team",
      entityType: "user",
      entityId: userId,
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof TeamConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    throw err;
  }
}
