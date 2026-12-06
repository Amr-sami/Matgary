import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { headers } from "next/headers";
import { consumeResetToken } from "@/lib/repo/password-reset";
import { rateLimit } from "@/lib/ratelimit";
import { clientIp as requestIp } from "@/lib/request-ip";
import { sendMail } from "@/lib/mailer";
import { buildPasswordChangedEmail } from "@/lib/mail/password-reset-code";

const schema = z.object({
  token: z.string().min(32).max(256),
  newPassword: z.string().min(8).max(128),
});

// Defence against token-stuffing: 20 attempts/hour/IP. A legitimate user
// only hits this once.
const RESET_LIMIT = 20;
const RESET_WINDOW_SEC = 60 * 60;

async function clientIp(): Promise<string> {
  return requestIp(await headers());
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "بيانات غير صحيحة" },
      { status: 400 },
    );
  }

  const ip = await clientIp();
  const rl = await rateLimit("pwd.reset.token", ip, {
    limit: RESET_LIMIT,
    windowSec: RESET_WINDOW_SEC,
    failClosed: true,
  });
  if (!rl.ok) {
    return NextResponse.json(
      { error: "محاولات كثيرة. حاول لاحقاً." },
      { status: 429 },
    );
  }

  const result = await consumeResetToken(parsed.data.token, parsed.data.newPassword);
  if (!result.ok) {
    const map = {
      invalid_token: "الرابط غير صالح أو منتهي الصلاحية. اطلب رابطاً جديداً.",
      weak_password: "كلمة المرور لازم تكون 8 أحرف على الأقل.",
      internal: "حدث خطأ. حاول مرة أخرى بعد قليل.",
    } as const;
    return NextResponse.json({ error: map[result.reason] }, { status: 400 });
  }

  // Tell the owner of the account (link flow and in-app code flow alike).
  // Not awaited: the password is already changed; mail must not delay it.
  void sendMail({ to: result.email, ...buildPasswordChangedEmail(result.locale) });

  return NextResponse.json({ ok: true });
}
