// M-7 — a super_admin issues a one-time MFA enrolment code for another,
// not-yet-enrolled admin. The code is returned ONCE (never stored in clear,
// never re-fetchable) and must reach that admin out of band — not in the
// same message as their temporary password. Audited (without the code).
import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/admin/permissions";
import { EnrollmentCodeError, issueAdminMfaEnrollmentCode } from "@/lib/admin/mfa-enrollment-codes";
import { clientIpOrNull } from "@/lib/request-ip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  // admin.manage = super_admin only; the MFA wall applies (no opt-out).
  const r = await requirePermission("admin.manage");
  if (!r.ok) return r.response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  try {
    const { code, expiresAt } = await issueAdminMfaEnrollmentCode({
      targetAdminId: id,
      issuerAdminId: r.session.adminId,
      via: "admin",
      ip: clientIpOrNull(req),
      userAgent: req.headers.get("user-agent"),
    });
    return NextResponse.json(
      { code, expiresAt: expiresAt.toISOString() },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    if (err instanceof EnrollmentCodeError) {
      return NextResponse.json({ error: err.code }, { status: err.status });
    }
    throw err;
  }
}
