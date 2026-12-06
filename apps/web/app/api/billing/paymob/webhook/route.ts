import { NextRequest, NextResponse } from "next/server";
import {
  parseMerchantOrderId,
  verifyPaymobHmac,
} from "@/lib/payments/paymob";
import { settleAttempt } from "@/lib/repo/subscriptions";
import { bustUserContextCache } from "@/lib/auth";
import { logActivity } from "@/lib/repo/activity";
import { withTenant } from "@/lib/db";
import { tenantMembers } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { logger } from "@/lib/logger";

// Paymob webhook handler.
//
// Paymob delivers transaction events both as a server-to-server POST and as
// a redirect to the success/failure URL. We accept POST only here — if the
// HMAC verifies, we settle the attempt; otherwise we 401 without doing
// anything. The `hmac` parameter arrives as a query string, not a header.

export const runtime = "nodejs"; // Drizzle/postgres-js — Node only.

export async function POST(req: NextRequest) {
  const url = req.nextUrl;
  const hmac = url.searchParams.get("hmac") ?? "";

  let body: { obj?: Record<string, unknown> };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "bad json" }, { status: 400 });
  }
  const txn = body.obj;
  if (!txn || typeof txn !== "object") {
    return NextResponse.json({ ok: false, error: "missing obj" }, { status: 400 });
  }

  if (!verifyPaymobHmac(txn, hmac)) {
    // Don't echo why we rejected; an attacker shouldn't learn whether HMAC
    // verification or config presence was the failure mode.
    return NextResponse.json({ ok: false }, { status: 401 });
  }

  const order = (txn.order ?? {}) as Record<string, unknown>;
  // SEC-16: `order.merchant_order_id` is NOT covered by the HMAC. It only
  // tells us which tenant's RLS context to look in; the authority is the
  // payment attempt we registered at checkout under the SIGNED `order.id`.
  // A merchant_order_id pointing at another tenant finds no such attempt.
  const hint = parseMerchantOrderId(order.merchant_order_id);
  const paymobOrderId = order.id == null ? "" : String(order.id);
  const transactionId = txn.id == null ? "" : String(txn.id);
  const amountCents = Number(txn.amount_cents);
  if (!hint || !paymobOrderId || !transactionId || !Number.isInteger(amountCents) || amountCents < 0) {
    logger.warn({ event: "paymob.webhook.unknown_order", paymobOrderId });
    return NextResponse.json({ ok: true, ignored: true });
  }

  // A pending, voided or refunded transaction is not a payment outcome:
  // acknowledge it and change nothing (a refund must never activate a plan,
  // and must not push the store to past_due either).
  if (txn.pending === true || txn.is_voided === true || txn.is_refunded === true) {
    logger.info({ event: "paymob.webhook.non_final", paymobOrderId });
    return NextResponse.json({ ok: true, ignored: true });
  }
  const success = txn.success === true;
  const outcome = await settleAttempt({
    tenantId: hint.tenantId,
    claimedPlanKey: hint.planKey,
    paymobOrderId,
    paymobTransactionId: `paymob:${transactionId}`,
    paidAmountEgp: amountCents / 100,
    currency: typeof txn.currency === "string" ? txn.currency : null,
    amountRule: "exact",
    success,
    failureReason: success
      ? null
      : (typeof txn.data === "object" && txn.data
          ? String((txn.data as Record<string, unknown>).message ?? "")
          : null) || null,
    rawPayload: txn,
  });

  if (outcome.kind !== "settled") {
    // Replays are acknowledged (so Paymob stops retrying) and change
    // nothing; a callback that does not match our order record is refused.
    logger.warn({
      event: outcome.kind === "duplicate" ? "paymob.webhook.duplicate" : "paymob.webhook.rejected",
      reason: outcome.kind === "rejected" ? outcome.reason : undefined,
      paymobOrderId,
    });
    return NextResponse.json({ ok: true, ignored: true });
  }

  // Drop the cached subscription view for every member of the tenant so the
  // next page load reflects the new state immediately (no 60s stale window).
  try {
    const members = await withTenant(hint.tenantId, (tx) =>
      tx
        .select({ userId: tenantMembers.userId })
        .from(tenantMembers)
        .where(eq(tenantMembers.tenantId, hint.tenantId)),
    );
    await Promise.all(members.map((m) => bustUserContextCache(m.userId)));
  } catch (err) {
    logger.warn({
      event: "paymob.webhook.cache_bust_failed",
      reason: err instanceof Error ? err.message : String(err),
    });
  }

  logActivity({
    tenantId: hint.tenantId,
    actorUserId: null,
    actorName: "Paymob",
    action: success ? "billing.payment_succeeded" : "billing.payment_failed",
    category: "settings",
    metadata: {
      plan: outcome.planKey,
      amountEgp: outcome.amountEgp,
      paymobOrderId,
      paymobTransactionId: transactionId,
    },
  });

  return NextResponse.json({ ok: true });
}
