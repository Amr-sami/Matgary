import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { forbidDuringImpersonation, markUserRevoked, requireTenant } from "@/lib/api/auth-helpers";
import { changeOwnPassword, TeamConflictError } from "@/lib/repo/team";
import { logActivity } from "@/lib/repo/activity";
import { bustUserContextCache } from "@/lib/auth";
import { bumpTokenVersion } from "@/lib/repo/account-security";
import { rateLimit } from "@/lib/ratelimit";
import { validationErrorResponse } from "@/lib/api/validation";

// 5 password changes / hour / user. Tight because this endpoint takes a
// plaintext current password and bcrypt-compares — perfect target for
// session-hijack credential reuse and CPU-burn denial.
const PWD_CHANGE_LIMIT = 5;
const PWD_CHANGE_WINDOW_SEC = 60 * 60;

const schema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8).max(128),
});

export async function POST(req: NextRequest) {
  // A bearer with the must-change-password claim is otherwise 403 everywhere;
  // this is the one route it has to reach (middleware.ts does the same for cookies).
  const r = await requireTenant({ allowPasswordChangeRequired: true, allowSubscriptionRequired: true });
  if (!r.ok) return r.response;
  // SEC-21 — never from an impersonation session.
  const imp = await forbidDuringImpersonation();
  if (imp) return imp;
  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  const limit = await rateLimit("pwd.change", r.ctx.userId, {
    limit: PWD_CHANGE_LIMIT,
    windowSec: PWD_CHANGE_WINDOW_SEC,
    failClosed: true,
  });
  if (!limit.ok) {
    return NextResponse.json(
      { error: "محاولات كثيرة. حاول لاحقاً." },
      { status: 429 },
    );
  }
  try {
    await changeOwnPassword(
      r.ctx.userId,
      parsed.data.currentPassword,
      parsed.data.newPassword,
    );
    // H09 — also invalidates every other live session for this user.
    await bumpTokenVersion(r.ctx.userId);
    // H4 — access tokens already in native hands die now, not at expiry.
    await markUserRevoked(r.ctx.userId);
    await bustUserContextCache(r.ctx.userId);
    logActivity({
      tenantId: r.ctx.tenantId,
      actorUserId: r.ctx.userId,
      action: "auth.password_change",
      category: "auth",
      entityType: "user",
      entityId: r.ctx.userId,
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof TeamConflictError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    throw err;
  }
}
