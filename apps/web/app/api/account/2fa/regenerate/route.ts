import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { forbidDuringImpersonation, requireTenant } from "@/lib/api/auth-helpers";
import {
  regenerateRecoveryCodes,
  TotpRateLimitedError,
} from "@/lib/repo/account-security";
import { logActivity } from "@/lib/repo/activity";
import { validationErrorResponse } from "@/lib/api/validation";
import { foldDigitCodeIfNumeric } from "@/lib/validation/request-rules";

const schema = z.object({
  password: z.string().min(1).max(128),
  code: z.preprocess(foldDigitCodeIfNumeric, z.string().min(6).max(8)),
});

// POST /api/account/2fa/regenerate — same auth as disable; replaces the
// stored hash array with a fresh batch + returns the plaintext codes once.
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
    const recoveryCodes = await regenerateRecoveryCodes(
      r.ctx.userId,
      parsed.data.password,
      parsed.data.code,
    );
    logActivity({
      tenantId: r.ctx.tenantId,
      actorUserId: r.ctx.userId,
      action: "auth.recovery_codes_regenerated",
      category: "auth",
      entityType: "user",
      entityId: r.ctx.userId,
    });
    return NextResponse.json({ recoveryCodes });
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
