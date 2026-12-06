import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { forbidDuringImpersonation, markUserRevoked, requireTenant } from "@/lib/api/auth-helpers";
import { disable2fa, TotpRateLimitedError } from "@/lib/repo/account-security";
import { logActivity } from "@/lib/repo/activity";
import { validationErrorResponse } from "@/lib/api/validation";
import { foldDigitCodeIfNumeric } from "@/lib/validation/request-rules";

const schema = z.object({
  password: z.string().min(1).max(128),
  code: z.preprocess(foldDigitCodeIfNumeric, z.string().min(6).max(8)),
});

// POST /api/account/2fa/disable — requires current password + a valid TOTP.
export async function POST(req: NextRequest) {
  const r = await requireTenant();
  if (!r.ok) return r.response;
  // SEC-21 — never from an impersonation session.
  const imp = await forbidDuringImpersonation();
  if (imp) return imp;
  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  try {
    await disable2fa(r.ctx.userId, parsed.data.password, parsed.data.code);
    // disable2fa bumps users.token_version (sign out everywhere); H4 —
    // access tokens already in native hands die now, not at expiry.
    await markUserRevoked(r.ctx.userId);
    logActivity({
      tenantId: r.ctx.tenantId,
      actorUserId: r.ctx.userId,
      action: "auth.2fa_disable",
      category: "auth",
      entityType: "user",
      entityId: r.ctx.userId,
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    // F-03 — rate-limit denial returns 429 before any 400/500 mapping.
    if (err instanceof TotpRateLimitedError) {
      return NextResponse.json({ error: "RATE_LIMITED" }, { status: 429 });
    }
    const code = err instanceof Error ? err.message : "UNKNOWN";
    const known = ["NOT_ENROLLED", "BAD_PASSWORD", "INVALID_TOTP"];
    if (known.includes(code)) {
      return NextResponse.json({ error: code }, { status: 400 });
    }
    return NextResponse.json({ error: "INTERNAL" }, { status: 500 });
  }
}
