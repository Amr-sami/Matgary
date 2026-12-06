// SEC-22 — begin authenticator enrolment for the signed-in admin. Reachable
// from a session that has not proved MFA yet (that is its purpose).
import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin/permissions";
import { AdminMfaError, startAdminMfaEnrollment } from "@/lib/admin/mfa";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const r = await requireAdmin({ allowMfaPending: true, allowMustRotate: true });
  if (!r.ok) return r.response;
  try {
    const preview = await startAdminMfaEnrollment({
      adminId: r.session.adminId,
      adminEmail: r.session.adminEmail,
      sessionId: r.session.sessionId,
      alreadyEnrolled: r.session.mfaEnrolled,
    });
    return NextResponse.json(preview);
  } catch (err) {
    if (err instanceof AdminMfaError) {
      return NextResponse.json({ error: err.code }, { status: err.status });
    }
    throw err;
  }
}
