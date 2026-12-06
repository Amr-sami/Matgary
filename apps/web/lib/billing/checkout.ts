import { and, eq } from "drizzle-orm";

import { withTenant } from "@/lib/db";
import { tenantMembers, tenants, users } from "@/lib/db/schema";
import { buildCustomerReference, createEasyKashPayment } from "@/lib/payments/easykash";
import { LIFETIME_FOUNDER_CAP, PLANS, isPeriodPlanKey, type PeriodPlanKey } from "@/lib/payments/plans";
import { getPlan } from "@/lib/plans";
import { countActiveLifetimeSubscriptions, ensureSubscription, recordPendingAttempt } from "@/lib/repo/subscriptions";

/**
 * Start an EasyKash checkout for a store's plan on behalf of its owner.
 * Used by the pay-by-link page (no session — the link is the authority).
 * The plan's price comes from platform_plans, never from the request.
 */

export type CheckoutResult =
  | { ok: true; url: string; customerReference: string; amountEgp: number }
  | { ok: false; code: "INVALID_PLAN" | "LIFETIME_SOLD_OUT" | "PROVIDER_FAILED"; detail?: unknown };

/** EasyKash wants a local Egyptian number (01xxxxxxxxx). */
function toLocalMobile(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  if (/^201\d{9}$/.test(digits)) return `0${digits.slice(2)}`;
  if (/^01\d{9}$/.test(digits)) return digits;
  return null;
}

export async function startStoreCheckout(input: {
  tenantId: string;
  planKey: string;
  /** Where EasyKash sends the payer back (must be a public https URL). */
  returnUrl: string;
}): Promise<CheckoutResult> {
  if (!isPeriodPlanKey(input.planKey)) return { ok: false, code: "INVALID_PLAN" };
  const planKey: PeriodPlanKey = input.planKey;
  const plan = await getPlan(planKey);
  const amount = plan?.priceEgp ?? PLANS[planKey].priceEgp ?? 0;
  if (!(plan?.purchasable ?? PLANS[planKey].purchasable) || amount <= 0) return { ok: false, code: "INVALID_PLAN" };
  if (planKey === "lifetime" && (await countActiveLifetimeSubscriptions()) >= LIFETIME_FOUNDER_CAP) {
    return { ok: false, code: "LIFETIME_SOLD_OUT" };
  }

  await ensureSubscription(input.tenantId);

  const owner = await withTenant(input.tenantId, async (tx) => {
    const [row] = await tx
      .select({
        email: users.email,
        userName: users.name,
        displayName: tenantMembers.displayName,
        phone: tenantMembers.phone,
        storeName: tenants.name,
      })
      .from(tenantMembers)
      .innerJoin(users, eq(users.id, tenantMembers.userId))
      .innerJoin(tenants, eq(tenants.id, tenantMembers.tenantId))
      .where(and(eq(tenantMembers.tenantId, input.tenantId), eq(tenantMembers.role, "owner")))
      .limit(1);
    return row;
  });

  const customerReference = buildCustomerReference(input.tenantId, planKey);
  const res = await createEasyKashPayment({
    amountEgp: amount,
    customerReference,
    name: owner?.displayName || owner?.userName || owner?.storeName || "Storo customer",
    email: owner?.email ?? "no-reply@thestoro.com",
    mobile: toLocalMobile(owner?.phone) ?? "01000000000",
    redirectUrl: input.returnUrl,
  });
  if (!res.ok) return { ok: false, code: "PROVIDER_FAILED", detail: res.error };

  await recordPendingAttempt({
    tenantId: input.tenantId,
    paymobOrderId: customerReference,
    amountEgp: amount,
    planKey,
    provider: "easykash",
  });
  return { ok: true, url: res.redirectUrl, customerReference, amountEgp: amount };
}
