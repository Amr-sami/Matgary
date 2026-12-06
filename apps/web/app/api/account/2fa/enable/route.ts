import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { forbidDuringImpersonation, requireTenant } from "@/lib/api/auth-helpers";
import { TotpRateLimitedError, verifyAndEnable } from "@/lib/repo/account-security";
import { logActivity } from "@/lib/repo/activity";
import { validationErrorResponse } from "@/lib/api/validation";
import { foldDigitCodeIfNumeric } from "@/lib/validation/request-rules";

const schema = z.object({
  secret: z.string().min(16).max(64),
  code: z.preprocess(foldDigitCodeIfNumeric, z.string().min(6).max(8)),
  /** SEC-21 — the CURRENT password, so a stolen session or an impersonating
   *  admin cannot bind their own authenticator to the owner's account. */
  password: z.string().min(1).max(200),
});

// POST /api/account/2fa/enable — verifies the pasted code against the
// (uncommitted) secret, then commits the secret + generates + stores the
// hashed recovery codes. Returns the plaintext recovery codes ONCE.
// Requires the current password; refused (409 ALREADY_ENABLED) when 2FA is
// already on — re-enrolment goes through disable (password + code) first.
export async function POST(req: NextRequest) {
  const r = await requireTenant();
  if (!r.ok) return r.response;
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
  try {
    // verifyAndEnable bumps users.token_version and revokes every session on
    // both transports (lib/session-revocation.ts).
    const { recoveryCodes } = await verifyAndEnable(
      r.ctx.userId,
      parsed.data.secret,
      parsed.data.code,
      parsed.data.password,
    );
    logActivity({
      tenantId: r.ctx.tenantId,
      actorUserId: r.ctx.userId,
      action: "auth.2fa_enable",
      category: "auth",
      entityType: "user",
      entityId: r.ctx.userId,
    });
    return NextResponse.json({ recoveryCodes });
  } catch (err) {
    if (err instanceof TotpRateLimitedError) {
      return NextResponse.json({ error: "RATE_LIMITED" }, { status: 429 });
    }
    const code = err instanceof Error ? err.message : "UNKNOWN";
    if (code === "INVALID_TOTP" || code === "BAD_PASSWORD") {
      return NextResponse.json({ error: code }, { status: 400 });
    }
    if (code === "ALREADY_ENABLED") {
      return NextResponse.json({ error: code }, { status: 409 });
    }
    return NextResponse.json({ error: "INTERNAL" }, { status: 500 });
  }
}
