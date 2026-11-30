import { NextRequest, NextResponse } from "next/server";
import { headers } from "next/headers";
import { z } from "zod";

import { resolvePayLink, payBaseUrl } from "@/lib/billing/pay-links";
import { startStoreCheckout } from "@/lib/billing/checkout";
import { isEasyKashConfigured } from "@/lib/payments/easykash";
import { rateLimit } from "@/lib/ratelimit";
import { clientIp } from "@/lib/request-ip";
import { logActivity } from "@/lib/repo/activity";

/**
 * POST /api/pay/{token}/checkout  { plan }
 *
 * Pay-by-link checkout: the emailed link is the only authority (no session).
 * It can only start a checkout for its own store; the price comes from
 * platform_plans. Public in middleware; rate-limited per IP.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({ plan: z.string().min(1).max(20) });

export async function POST(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const rl = await rateLimit("pay.checkout.ip", clientIp(await headers()), { limit: 20, windowSec: 60 * 60 });
  if (!rl.ok) return NextResponse.json({ error: "RATE_LIMITED" }, { status: 429 });

  const { token } = await params;
  const link = await resolvePayLink(token);
  if (!link) return NextResponse.json({ error: "LINK_INVALID" }, { status: 410 });

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "INVALID_BODY" }, { status: 400 });
  if (!isEasyKashConfigured()) return NextResponse.json({ error: "PAYMENTS_OFF" }, { status: 503 });

  const result = await startStoreCheckout({
    tenantId: link.tenantId,
    planKey: parsed.data.plan,
    returnUrl: `${payBaseUrl()}/pay/done`,
  });
  if (!result.ok) {
    const status = result.code === "PROVIDER_FAILED" ? 502 : result.code === "LIFETIME_SOLD_OUT" ? 409 : 400;
    if (result.code === "PROVIDER_FAILED") console.warn("[pay] checkout failed:", result.detail);
    return NextResponse.json(
      {
        error: result.code,
        ...(process.env.NODE_ENV !== "production" && result.code === "PROVIDER_FAILED" ? { detail: result.detail } : {}),
      },
      { status },
    );
  }

  logActivity({
    tenantId: link.tenantId,
    actorUserId: null,
    actorName: "Pay link",
    action: "billing.checkout_started",
    category: "settings",
    metadata: { plan: parsed.data.plan, amountEgp: result.amountEgp, provider: "easykash", via: "pay_link" },
  });
  return NextResponse.json({ url: result.url });
}
