import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { admins } from "@/lib/db/schema";
import { getAdminDb } from "@/lib/admin/db";
import {
  appendPasswordHistory,
  comparePassword,
  hashPassword,
  isPasswordReused,
  validatePasswordShape,
} from "@/lib/admin/auth";
import { revokeAllSessionsForAdmin, ADMIN_SESSION_COOKIE, createSession } from "@/lib/admin/session";
import { rateLimitReserve } from "@/lib/ratelimit";
import { requireAdmin } from "@/lib/admin/permissions";
import { logAuditEvent } from "@/lib/admin/audit";
import { clientIp } from "@/lib/request-ip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(1).max(200),
});

export async function POST(req: NextRequest) {
  // The rotation screen must stay reachable for an admin who is forced to
  // rotate — this is the one write that clears must_rotate.
  const r = await requireAdmin({ allowMustRotate: true });
  if (!r.ok) return r.response;
  const ip = clientIp(req);
  const ua = req.headers.get("user-agent") ?? null;

  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "INVALID" }, { status: 400 });
  }
  const { currentPassword, newPassword } = parsed.data;

  const shapeError = validatePasswordShape(newPassword);
  if (shapeError) {
    return NextResponse.json({ error: shapeError }, { status: 400 });
  }

  const db = getAdminDb();
  const [me] = await db
    .select({ id: admins.id, passwordHash: admins.passwordHash })
    .from(admins)
    .where(eq(admins.id, r.session.adminId))
    .limit(1);
  if (!me) {
    return NextResponse.json({ error: "INVALID" }, { status: 400 });
  }

  // SEC-15 sweep — the current-password check is a guessable comparison:
  // reserve the attempt atomically first (fails closed on a Redis error),
  // give it back only when the password was right.
  const attempt = await rateLimitReserve("admin.pwd.rotate", me.id, {
    limit: 5,
    windowSec: 15 * 60,
    failClosed: true,
  });
  if (!attempt.ok) {
    return NextResponse.json({ error: "RATE_LIMITED" }, { status: 429 });
  }
  const currentMatches = await comparePassword(currentPassword, me.passwordHash);
  if (!currentMatches) {
    return NextResponse.json({ error: "WRONG_CURRENT" }, { status: 400 });
  }
  await attempt.release();

  if (await isPasswordReused(me.id, newPassword)) {
    return NextResponse.json({ error: "PASSWORD_REUSED" }, { status: 400 });
  }

  const newHash = await hashPassword(newPassword);

  await db
    .update(admins)
    .set({ passwordHash: newHash, mustRotate: false, updatedAt: new Date() })
    .where(eq(admins.id, me.id));
  await appendPasswordHistory(me.id, newHash);

  // Revoke every other session (defense in depth — if the old password was
  // already compromised, the attacker's parallel session dies here too).
  await revokeAllSessionsForAdmin(me.id);

  // Issue a fresh session for the rotator so they aren't kicked back to /login.
  // The rotating session already proved MFA (requireAdmin's wall), so the
  // replacement inherits that.
  const session = await createSession({
    adminId: me.id,
    ip,
    userAgent: ua,
    mfaVerified: r.session.mfaVerified,
  });

  await logAuditEvent({
    adminId: me.id,
    action: "auth.rotate_password",
    ip,
    userAgent: ua,
  });

  const res = NextResponse.json({ ok: true, redirectTo: "/admin" });
  res.cookies.set(ADMIN_SESSION_COOKIE, session.token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: 8 * 60 * 60,
  });
  return res;
}
