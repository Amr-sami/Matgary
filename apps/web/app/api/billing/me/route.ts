import { NextResponse } from "next/server";
import { requireTenant } from "@/lib/api/auth-helpers";
import {
  ensureSubscription,
  listPaymentAttempts,
} from "@/lib/repo/subscriptions";
import { isPaymobConfigured } from "@/lib/payments/paymob";
import { isEasyKashConfigured } from "@/lib/payments/easykash";

export async function GET() {
  // A lapsed subscription is exactly when this screen must render — the
  // native /billing route is where SUBSCRIPTION_REQUIRED sends the user.
  const r = await requireTenant({ allowSubscriptionRequired: true });
  if (!r.ok) return r.response;

  const sub = await ensureSubscription(r.ctx.tenantId);
  // SEC-28 / A1-07: every member may see the subscription state (staff on a
  // lapsed store land on /billing), but payment history is owner-only like
  // the rest of billing.
  const history = r.ctx.role === "owner" ? await listPaymentAttempts(r.ctx.tenantId, 30) : [];

  return NextResponse.json({
    ...sub,
    // "Can the owner pay?" — either provider counts (field name kept for clients).
    paymobConfigured: isPaymobConfigured() || isEasyKashConfigured(),
    history: history.map((h) => ({
      id: h.id,
      paymobOrderId: h.paymobOrderId,
      amountEgp: h.amountEgp,
      // A checkout left open for a day was never paid — show it as such
      // rather than "awaiting confirmation" forever.
      status:
        h.status === "pending" && Date.now() - new Date(h.attemptedAt).getTime() > 24 * 60 * 60 * 1000
          ? "abandoned"
          : h.status,
      failureReason: h.failureReason,
      attemptedAt: h.attemptedAt,
      settledAt: h.settledAt,
    })),
  });
}
