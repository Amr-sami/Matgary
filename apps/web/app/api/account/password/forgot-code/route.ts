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
const schema = z.object({ email: z.string().trim().email().max(200) });

// Same budgets as the link flow (/forgot): 5 per IP and 3 per email per hour,
// plus a per-email cooldown and daily cap. Automated testers (e.g. Google
// Play's review devices, which rotate IPs) tapped "forgot password" with one
// address three times a minute; every tap mailed a fresh code to a real
// inbox. Now one address gets at most one code per 2 minutes and 5 a day —
// the code already sent stays valid for CODE_TTL_SEC, so a real user who
// taps twice loses nothing.
const IP_LIMIT = 5;
const EMAIL_LIMIT = 3;
const WINDOW_SEC = 60 * 60;
const EMAIL_COOLDOWN_SEC = 2 * 60;
const EMAIL_DAILY_LIMIT = 5;

export async function POST(req: NextRequest) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_email" }, { status: 400 });
  }
  const email = parsed.data.email.trim().toLowerCase();

  const ip = requestIp(await headers());
  const ipRl = await rateLimit("pwd.code", ip, { limit: IP_LIMIT, windowSec: WINDOW_SEC, failClosed: true });
  if (!ipRl.ok) return NextResponse.json({ ok: true });
  const emailHash = crypto.createHash("sha256").update(email).digest("hex");
  const cooldown = await rateLimit("pwd.code.email.cool", emailHash, { limit: 1, windowSec: EMAIL_COOLDOWN_SEC, failClosed: true });
  if (!cooldown.ok) return NextResponse.json({ ok: true });
  const emailRl = await rateLimit("pwd.code.email", emailHash, { limit: EMAIL_LIMIT, windowSec: WINDOW_SEC, failClosed: true });
  if (!emailRl.ok) return NextResponse.json({ ok: true });
  const dailyRl = await rateLimit("pwd.code.email.day", emailHash, { limit: EMAIL_DAILY_LIMIT, windowSec: 24 * 60 * 60, failClosed: true });
  if (!dailyRl.ok) return NextResponse.json({ ok: true });

  const issued = await issueResetCode(email);
  if (issued.emailExists) {
    const tpl = buildResetCodeEmail(issued.locale, issued.code, CODE_TTL_SEC / 60);
    await sendMail({ to: email, ...tpl });
  }
  return NextResponse.json({ ok: true });
}
