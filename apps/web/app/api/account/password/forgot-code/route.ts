import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { z } from "zod";

import { issueResetCode, CODE_TTL_SEC } from "@/lib/repo/password-reset-code";
import { buildResetCodeEmail } from "@/lib/mail/password-reset-code";
import { sendMail } from "@/lib/mailer";
import { rateLimit } from "@/lib/ratelimit";
import { clientIp as requestIp } from "@/lib/request-ip";

/**
 * POST /api/account/password/forgot-code { email }
 * Step 1 of the in-app reset: email a 6-digit code. Public (no session).
 * Always answers 200 { ok: true } — for unknown emails and when throttled —
 * so it cannot be used to find out which emails have accounts.
 */
const schema = z.object({ email: z.string().email().max(200) });

// Same budgets as the link flow (/forgot): 5 per IP and 3 per email per hour.
const IP_LIMIT = 5;
const EMAIL_LIMIT = 3;
const WINDOW_SEC = 60 * 60;

export async function POST(req: NextRequest) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_email" }, { status: 400 });
  }
  const email = parsed.data.email.trim().toLowerCase();

  const ip = requestIp(await headers());
  const ipRl = await rateLimit("pwd.code", ip, { limit: IP_LIMIT, windowSec: WINDOW_SEC });
  if (!ipRl.ok) return NextResponse.json({ ok: true });
  const emailHash = crypto.createHash("sha256").update(email).digest("hex");
  const emailRl = await rateLimit("pwd.code.email", emailHash, { limit: EMAIL_LIMIT, windowSec: WINDOW_SEC });
  if (!emailRl.ok) return NextResponse.json({ ok: true });

  const issued = await issueResetCode(email);
  if (issued.emailExists) {
    const tpl = buildResetCodeEmail(issued.locale, issued.code, CODE_TTL_SEC / 60);
    await sendMail({ to: email, ...tpl });
  }
  return NextResponse.json({ ok: true });
}
