import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin/permissions";
import { ADMIN_SESSION_COOKIE, revokeSession } from "@/lib/admin/session";
import { logAuditEvent } from "@/lib/admin/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  // Signing out must always work, rotation pending or not.
  const r = await requireAdmin({ allowMustRotate: true, allowMfaPending: true });
  if (!r.ok) return r.response;

  await revokeSession(r.session.sessionId);
  await logAuditEvent({
    adminId: r.session.adminId,
    action: "auth.logout",
  });

  const res = NextResponse.json({ ok: true });
  res.cookies.set(ADMIN_SESSION_COOKIE, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: 0,
  });
  return res;
}
