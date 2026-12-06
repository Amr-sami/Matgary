// SEC-22 — finish authenticator enrolment: prove a code from the secret that
// /mfa/start staged for THIS session. Marks the session MFA-verified.
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/admin/permissions";
import { AdminMfaError, enableAdminMfa } from "@/lib/admin/mfa";
import { logAuditEvent } from "@/lib/admin/audit";
import { clientIp } from "@/lib/request-ip";
import { foldDigitCode } from "@/lib/validation/request-rules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({ code: z.preprocess(foldDigitCode, z.string().trim().min(6).max(10)) });

export async function POST(req: NextRequest) {
  const r = await requireAdmin({ allowMfaPending: true, allowMustRotate: true });
  if (!r.ok) return r.response;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "INVALID" }, { status: 400 });
  try {
    await enableAdminMfa({
      adminId: r.session.adminId,
      sessionId: r.session.sessionId,
      code: parsed.data.code,
    });
  } catch (err) {
    if (err instanceof AdminMfaError) {
      return NextResponse.json({ error: err.code }, { status: err.status });
    }
    throw err;
  }
  await logAuditEvent({
    adminId: r.session.adminId,
    action: "auth.mfa_enrolled",
    ip: clientIp(req),
    userAgent: req.headers.get("user-agent"),
  });
  return NextResponse.json({
    ok: true,
    redirectTo: r.session.mustRotate ? "/admin/account/password?required=1" : "/admin",
  });
}
