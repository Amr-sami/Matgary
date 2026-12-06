import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { z } from "zod";

import { verifyResetCode } from "@/lib/repo/password-reset-code";
import { rateLimit } from "@/lib/ratelimit";
import { clientIp as requestIp } from "@/lib/request-ip";
import { foldDigitCode } from "@/lib/validation/request-rules";

/**
 * POST /api/account/password/verify-code { email, code }
 * Step 2 of the in-app reset. A correct code is burned and exchanged for a
 * 15-minute single-use reset token, which step 3 sends to
 * POST /api/account/password/reset { token, newPassword }.
 *
 * Errors (400): { code: "invalid_code", attemptsLeft? } | { code: "too_many_attempts" }
 * Unknown email, expired code and wrong code all answer "invalid_code".
 */
const schema = z.object({
  email: z.string().trim().email().max(200),
  // Arabic-Indic / Persian digits fold to ASCII before the 6-digit check.
  code: z.preprocess(foldDigitCode, z.string().regex(/^\d{6}$/)),
});

// Per-IP ceiling on top of the per-code 5-attempt limit.
const IP_LIMIT = 20;
const WINDOW_SEC = 60 * 60;

export async function POST(req: NextRequest) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ code: "invalid_code" }, { status: 400 });
  }
  const ip = requestIp(await headers());
  const rl = await rateLimit("pwd.code.verify", ip, { limit: IP_LIMIT, windowSec: WINDOW_SEC, failClosed: true });
  if (!rl.ok) return NextResponse.json({ code: "rate_limited" }, { status: 429 });

  const res = await verifyResetCode(parsed.data.email, parsed.data.code);
  if (res.ok) return NextResponse.json({ ok: true, token: res.token });
  if (res.reason === "internal") return NextResponse.json({ code: "internal" }, { status: 500 });
  return NextResponse.json(
    { code: res.reason, ...(res.attemptsLeft != null ? { attemptsLeft: res.attemptsLeft } : {}) },
    { status: 400 },
  );
}
