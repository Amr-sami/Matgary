import { NextResponse } from "next/server";

import { requireTenant } from "@/lib/api/auth-helpers";
import { bustUserContextCache } from "@/lib/auth";
import { logActivity } from "@/lib/repo/activity";
import { removeTeamMember, TeamConflictError } from "@/lib/repo/team";
import { rateLimit } from "@/lib/ratelimit";

/**
 * POST /api/account/delete-self — a staff member deletes their OWN account
 * (App Store 5.1.1(v): every account must be deletable by its user, in the
 * app). Same effect as the owner removing them from Team: the membership and
 * the user row go now, their sign-ins stop working, their devices are
 * revoked. The store's data (sales they rang up, etc.) stays with the store.
 *
 * Owners use /api/account/delete instead (whole store, 30-day grace).
 */
export async function POST() {
  const r = await requireTenant({ allowSubscriptionRequired: true });
  if (!r.ok) return r.response;
  if (r.ctx.role === "owner") {
    return NextResponse.json({ error: "OWNER_USE_STORE_DELETE" }, { status: 409 });
  }
  const rl = await rateLimit("account.delete_self", r.ctx.userId, { limit: 3, windowSec: 60 * 60 });
  if (!rl.ok) return NextResponse.json({ error: "RATE_LIMITED" }, { status: 429 });

  try {
    // Log first: the user row is gone afterwards.
    logActivity({
      tenantId: r.ctx.tenantId,
      actorUserId: r.ctx.userId,
      action: "team.self_delete",
      category: "team",
      entityType: "user",
      entityId: r.ctx.userId,
    });
    await removeTeamMember(r.ctx.tenantId, r.ctx.userId);
    await bustUserContextCache(r.ctx.userId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof TeamConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    throw err;
  }
}
