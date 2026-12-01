import { NextResponse } from "next/server";
import { z } from "zod";

import { requireTenant } from "@/lib/api/auth-helpers";
import { sendPayLinkEmail } from "@/lib/billing/pay-link-email";
import { isPeriodPlanKey } from "@/lib/payments/plans";
import { rateLimit } from "@/lib/ratelimit";

/**
 * POST /api/billing/pay-link  { plan? }
 *
 * The app never sells (App Store / Play): its Subscribe button calls this,
 * and the owner gets an email with a pay link (plan pre-selected) to finish
 * on the web. Owner only; 5 per hour per store.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({ plan: z.string().max(12).optional() });

/** s***@gmail.com — enough for the owner to recognise, not a full address. */
function maskEmail(email: string): string {
  const [user, domain] = email.split("@");
  if (!domain) return email;
  return `${user.slice(0, 1)}***@${domain}`;
}

export async function POST(req: Request) {
  // Web only. The native app (bearer-token transport) must not be able to
  // start a purchase, even from an old app version that still has the button
  // (App Store 3.1.1 / Google Play Payments). Pay links reach the owner by the
  // server's own reminder emails instead.
  if (/^Bearer\s+\S/i.test(req.headers.get("authorization") ?? "")) {
    return NextResponse.json({ error: "WEB_ONLY" }, { status: 403 });
  }
  const r = await requireTenant({ allowSubscriptionRequired: true });
  if (!r.ok) return r.response;
  if (r.ctx.role !== "owner") {
    return NextResponse.json({ error: "OWNER_ONLY" }, { status: 403 });
  }

  const rl = await rateLimit("billing.pay_link", r.ctx.tenantId, { limit: 5, windowSec: 60 * 60 });
  if (!rl.ok) return NextResponse.json({ error: "RATE_LIMITED" }, { status: 429 });

  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})));
  const plan = parsed.success && parsed.data.plan && isPeriodPlanKey(parsed.data.plan) ? parsed.data.plan : undefined;

  const out = await sendPayLinkEmail(r.ctx.tenantId, { kind: "now" }, { plan });
  if (!out.delivered || !out.to) {
    return NextResponse.json({ error: "EMAIL_FAILED" }, { status: 502 });
  }
  return NextResponse.json({ sentTo: maskEmail(out.to) });
}
