import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { forbidDuringImpersonation, requireTenant } from "@/lib/api/auth-helpers";
import { withTenant } from "@/lib/db";
import { tenants } from "@/lib/db/schema";
import { scheduleDeletion } from "@/lib/repo/tenant-deletion";
import { logActivity } from "@/lib/repo/activity";
import { rateLimit } from "@/lib/ratelimit";
import { validationErrorResponse } from "@/lib/api/validation";
import { zText } from "@/lib/validation/schemas";

const schema = z.object({
  confirmSlug: zText(80, 1),
});

// GET /api/account/delete — is the owner's store already scheduled for
// deletion? { scheduledAt: ISO | null }. Lets the app's "Delete account"
// screen show the date + a cancel button instead of the delete button.
export async function GET() {
  const r = await requireTenant({ allowSubscriptionRequired: true });
  if (!r.ok) return r.response;
  // SEC-21 — never from an impersonation session.
  const imp = await forbidDuringImpersonation();
  if (imp) return imp;
  if (r.ctx.role !== "owner") return NextResponse.json({ scheduledAt: null });
  const [t] = await withTenant(r.ctx.tenantId, (tx) =>
    tx
    .select({ at: tenants.deletionScheduledAt })
    .from(tenants)
    .where(eq(tenants.id, r.ctx.tenantId))
    .limit(1),
  );
  return NextResponse.json({ scheduledAt: t?.at ? new Date(t.at).toISOString() : null });
}

// POST /api/account/delete — schedule deletion for owner's tenant in 30 days.
// Confirmation requires the user to type the tenant slug; rate-limit prevents
// the modal from being weaponised (3 / 24 h / user).
const DELETE_LIMIT = 3;
const DELETE_WINDOW_SEC = 24 * 60 * 60;

export async function POST(req: NextRequest) {
  // Reachable behind the subscription wall: deleting the account must work
  // even when the store is inactive (App Store 5.1.1(v), Play account deletion).
  const r = await requireTenant({ allowSubscriptionRequired: true });
  if (!r.ok) return r.response;
  // SEC-21 — never from an impersonation session.
  const imp = await forbidDuringImpersonation();
  if (imp) return imp;
  if (r.ctx.role !== "owner") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  const rl = await rateLimit("account.delete", r.ctx.userId, {
    limit: DELETE_LIMIT,
    windowSec: DELETE_WINDOW_SEC,
  });
  if (!rl.ok) {
    return NextResponse.json({ error: "محاولات كثيرة" }, { status: 429 });
  }
  const [t] = await withTenant(r.ctx.tenantId, (tx) =>
    tx
    .select({ slug: tenants.slug })
    .from(tenants)
    .where(eq(tenants.id, r.ctx.tenantId))
    .limit(1),
  );
  if (!t || t.slug !== parsed.data.confirmSlug.trim()) {
    return NextResponse.json({ error: "SLUG_MISMATCH" }, { status: 400 });
  }
  const scheduledAt = await scheduleDeletion(r.ctx.tenantId);
  logActivity({
    tenantId: r.ctx.tenantId,
    actorUserId: r.ctx.userId,
    action: "tenant.deletion_scheduled",
    category: "settings",
    entityType: "tenant",
    entityId: r.ctx.tenantId,
    metadata: { scheduledAt: scheduledAt.toISOString() },
  });
  return NextResponse.json({ scheduledAt: scheduledAt.toISOString() });
}
