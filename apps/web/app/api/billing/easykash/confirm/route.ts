import { NextResponse } from "next/server";
import { and, desc, eq, like } from "drizzle-orm";

import { requireTenant } from "@/lib/api/auth-helpers";
import { withTenant } from "@/lib/db";
import { paymentAttempts } from "@/lib/db/schema";
import { isEasyKashConfigured } from "@/lib/payments/easykash";
import { processEasyKashPayment } from "@/lib/payments/easykash-settle";

/**
 * "Back from EasyKash" check. The /billing page calls this when the owner
 * returns from the hosted payment page (?payment=return): it asks EasyKash
 * about this store's latest pending EasyKash checkout and activates the plan
 * if it is PAID. Works even when the Callback URL can't reach us (local dev)
 * and makes activation instant instead of waiting for the callback.
 * Only the reference is ours; status and amount come from EasyKash.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  const r = await requireTenant({ allowSubscriptionRequired: true });
  if (!r.ok) return r.response;
  if (r.ctx.role !== "owner") {
    return NextResponse.json({ error: "العملية متاحة لصاحب المتجر فقط." }, { status: 403 });
  }
  if (!isEasyKashConfigured()) return NextResponse.json({ result: "not_configured" });

  const tenantId = r.ctx.tenantId;
  const [pending] = await withTenant(tenantId, (tx) =>
    tx
      .select({ ref: paymentAttempts.paymobOrderId })
      .from(paymentAttempts)
      .where(
        and(
          eq(paymentAttempts.tenantId, tenantId),
          eq(paymentAttempts.status, "pending"),
          like(paymentAttempts.paymobOrderId, `${tenantId}\\_%`),
        ),
      )
      .orderBy(desc(paymentAttempts.attemptedAt))
      .limit(1),
  );
  if (!pending?.ref) return NextResponse.json({ result: "none_pending" });

  const out = await processEasyKashPayment({ customerReference: pending.ref }, { confirmViaInquiry: true });
  return NextResponse.json({ result: out.kind, reason: "reason" in out ? out.reason : undefined });
}
