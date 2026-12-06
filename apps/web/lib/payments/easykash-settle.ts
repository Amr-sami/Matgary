import { eq } from "drizzle-orm";
import { notifyOwner } from "@/lib/ops/owner-alerts";

import {
  hasEasyKashHmacSecret,
  inquireEasyKash,
  parseCustomerReference,
  verifyEasyKashSignature,
  type EasyKashCallback,
} from "@/lib/payments/easykash";
import { isPeriodPlanKey, PLANS } from "@/lib/payments/plans";
import { getPlan } from "@/lib/plans";
import { settleAttempt } from "@/lib/repo/subscriptions";
import { bustUserContextCache } from "@/lib/auth";
import { logActivity } from "@/lib/repo/activity";
import { withTenant } from "@/lib/db";
import { tenantMembers, tenants } from "@/lib/db/schema";
import { redis } from "@/lib/redis";
import { logger } from "@/lib/logger";
import { markPayLinksUsed } from "@/lib/billing/pay-links";

/**
 * Turn an EasyKash payment report into an active plan. Shared by the
 * Callback URL route and the "back from payment" confirm route.
 *
 * Trust: with an HMAC secret the signed payload is verified; without one
 * (or when `confirmViaInquiry` is set) only the reference is trusted and the
 * status/amount come from EasyKash's inquiry API.
 */
export type EasyKashOutcome =
  | { kind: "activated"; status: 200 }
  | { kind: "ignored"; status: 200; reason: string }
  | { kind: "rejected"; status: 400 | 401; reason: string };

export async function processEasyKashPayment(
  input: EasyKashCallback,
  opts: { confirmViaInquiry?: boolean } = {},
): Promise<EasyKashOutcome> {

  let payload = input;
  const ref = payload.customerReference ?? "";

  if (hasEasyKashHmacSecret() && !opts.confirmViaInquiry) {
    if (!verifyEasyKashSignature(payload)) {
      logger.warn({ event: "easykash.callback.bad_signature", ref: payload.customerReference ?? null });
      return { kind: "rejected", status: 401, reason: "bad signature" };
    }
  } else {
    // No HMAC secret issued yet: trust nothing in the request except the
    // reference, and ask EasyKash itself what happened to that payment.
    const confirmed = ref ? await inquireEasyKash(ref) : null;
    if (!confirmed) {
      logger.warn({ event: "easykash.callback.inquiry_failed", ref });
      return { kind: "rejected", status: 401, reason: "could not confirm" };
    }
    payload = {
      customerReference: ref,
      status: confirmed.status,
      Amount: String(confirmed.amount),
      easykashRef: confirmed.easykashRef,
      PaymentMethod: confirmed.paymentMethod,
    };
  }

  const parsed = parseCustomerReference(ref);
  if (!parsed || !isPeriodPlanKey(parsed.planKey)) {
    logger.warn({ event: "easykash.callback.unknown_reference", ref });
    return { kind: "ignored", status: 200, reason: "unknown reference" };
  }

  const status = String(payload.status ?? "").toUpperCase();
  if (status !== "PAID") {
    // Only PAID is documented for callbacks; anything else is acknowledged
    // so EasyKash stops retrying, and left for the owner to retry.
    logger.info({ event: "easykash.callback.not_paid", ref, status });
    return { kind: "ignored", status: 200, reason: `status ${status || "unknown"}` };
  }

  // Never activate a plan for less than its price. EasyKash may add its
  // fees on top when they are charged to the buyer, so more is fine.
  const planKey = parsed.planKey;
  const plan = await getPlan(planKey);
  const price = plan?.priceEgp ?? PLANS[planKey].priceEgp ?? 0;
  const paid = Number(payload.Amount ?? 0);
  if (!(paid + 0.01 >= price)) {
    logger.warn({ event: "easykash.callback.amount_too_low", ref, paid, price });
    return { kind: "rejected", status: 400, reason: "amount mismatch" };
  }

  // SEC-16: bind to the attempt registered at checkout under this exact
  // reference. Its row — not the callback — fixes tenant, plan and expected
  // amount; the row lock + conditional update make the callback and the
  // "back from payment" confirm settle it once (SEC-17).
  const outcome = await settleAttempt({
    tenantId: parsed.tenantId,
    claimedPlanKey: planKey,
    paymobOrderId: ref,
    paymobTransactionId: `easykash:${payload.easykashRef ?? ref}`,
    paidAmountEgp: paid,
    amountRule: "at_least",
    success: true,
    rawPayload: { provider: "easykash", ...payload, signatureHash: undefined },
  });
  if (outcome.kind === "duplicate") {
    return { kind: "ignored", status: 200, reason: "already settled" };
  }
  if (outcome.kind === "rejected") {
    logger.warn({ event: "easykash.callback.rejected", ref, reason: outcome.reason });
    return outcome.reason === "amount_mismatch"
      ? { kind: "rejected", status: 400, reason: "amount mismatch" }
      : { kind: "ignored", status: 200, reason: "unknown reference" };
  }

  // Any pay-by-link for this store has done its job.
  await markPayLinksUsed(parsed.tenantId).catch(() => {});

  try {
    const members = await withTenant(parsed.tenantId, (tx) =>
      tx
        .select({ userId: tenantMembers.userId })
        .from(tenantMembers)
        .where(eq(tenantMembers.tenantId, parsed.tenantId)),
    );
    await Promise.all(members.map((m) => bustUserContextCache(m.userId)));
  } catch (err) {
    logger.warn({ event: "easykash.callback.cache_bust_failed", reason: err instanceof Error ? err.message : String(err) });
  }

  logActivity({
    tenantId: parsed.tenantId,
    actorUserId: null,
    actorName: "EasyKash",
    action: "billing.payment_succeeded",
    category: "settings",
    metadata: {
      plan: planKey,
      amountEgp: price,
      paidEgp: paid,
      paymentMethod: payload.PaymentMethod ?? null,
      easykashRef: payload.easykashRef ?? null,
      customerReference: ref,
    },
  });

  // Owner alert, once per payment: the callback and the "back from payment"
  // confirm can both settle the same reference.
  void (async () => {
    try {
      if (redis) {
        const fresh = await redis.set(`owner-alert:payment:${ref}`, "1", "EX", 7 * 86_400, "NX");
        if (fresh !== "OK") return;
      }
      const [t] = await withTenant(parsed.tenantId, (tx) =>
        tx
          .select({ name: tenants.name, isDemo: tenants.isDemo })
          .from(tenants)
          .where(eq(tenants.id, parsed.tenantId))
          .limit(1),
      );
      if (!t || t.isDemo) return;
      await notifyOwner({
        kind: "payment",
        store: t.name,
        plan: planKey,
        amountEgp: paid,
        method: typeof payload.PaymentMethod === "string" ? payload.PaymentMethod : null,
      });
    } catch {
      /* never block activation */
    }
  })();

  return { kind: "activated", status: 200 };
}
