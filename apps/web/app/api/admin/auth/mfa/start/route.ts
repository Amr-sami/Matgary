// SEC-22 / M-7 — begin authenticator enrolment for the signed-in admin.
// Reachable from a session that has not proved MFA yet (that is its purpose),
// but only with a one-time enrolment code a super_admin (or the operator CLI)
// issued for this admin: the password alone no longer enrols.
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin/permissions";
import { AdminMfaError, startAdminMfaEnrollment } from "@/lib/admin/mfa";
import { clientIp } from "@/lib/request-ip";
import { zText } from "@/lib/validation/schemas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({ enrollmentCode: zText(64, 1) });

export async function POST(req: NextRequest) {
  const r = await requireAdmin({ allowMfaPending: true, allowMustRotate: true });
  if (!r.ok) return r.response;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "ENROLLMENT_CODE_REQUIRED" }, { status: 400 });
  }
  try {
    const preview = await startAdminMfaEnrollment({
      adminId: r.session.adminId,
      adminEmail: r.session.adminEmail,
      sessionId: r.session.sessionId,
      alreadyEnrolled: r.session.mfaEnrolled,
      enrollmentCode: parsed.data.enrollmentCode,
      ip: clientIp(req),
      userAgent: req.headers.get("user-agent"),
    });
    return NextResponse.json(preview);
  } catch (err) {
    if (err instanceof AdminMfaError) {
      return NextResponse.json({ error: err.code }, { status: err.status });
    }
    throw err;
  }
}
