import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireTenant } from "@/lib/api/auth-helpers";
import { db, withTenant } from "@/lib/db";
import { tenants, tenantMembers, users } from "@/lib/db/schema";
import {
  createCheckout,
  isPaymobConfigured,
} from "@/lib/payments/paymob";
import {
  buildCustomerReference,
  createEasyKashPayment,
  isEasyKashConfigured,
} from "@/lib/payments/easykash";
import {
  LIFETIME_FOUNDER_CAP,
  PERIOD_PLAN_KEYS,
  PLANS,
  type PeriodPlanKey,
  type PlanKey,
} from "@/lib/payments/plans";
import { countActiveLifetimeSubscriptions } from "@/lib/repo/subscriptions";
import { getPlan } from "@/lib/plans";
import {
  ensureSubscription,
  recordPendingAttempt,
} from "@/lib/repo/subscriptions";
import { logActivity } from "@/lib/repo/activity";
import { validationErrorResponse } from "@/lib/api/validation";

const schema = z.object({
  plan: z.enum(PERIOD_PLAN_KEYS as [PeriodPlanKey, ...PeriodPlanKey[]]),
});

export async function POST(req: NextRequest) {
  // A lapsed owner is EXACTLY who calls this. Cookie sessions get here because
  // middleware whitelists /api/billing/*; a bearer (mobile) session carries
  // `sub_ok=false` in its token and resolveSession would 402 before the
  // handler runs — so the wall must be lifted here, for this route only.
  const r = await requireTenant({ allowSubscriptionRequired: true });
  if (!r.ok) return r.response;
  // Only owners can subscribe — staff have no business spending the shop's money.
  if (r.ctx.role !== "owner") {
    return NextResponse.json(
      { error: "العملية متاحة لصاحب المتجر فقط." },
      { status: 403 },
    );
  }

  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }

  // EasyKash is preferred when its keys are set; Paymob otherwise.
  const provider = isEasyKashConfigured() ? "easykash" : isPaymobConfigured() ? "paymob" : null;
  if (!provider) {
    return NextResponse.json(
      {
        error:
          "بوابة الدفع غير مهيأة بعد. سيتم تفعيلها قريباً — راسلنا للترقية يدوياً.",
      },
      { status: 503 },
    );
  }

  const planKey = parsed.data.plan as PlanKey;
  // Spec 04: pull plan price + purchasable from the DB (via getPlan) so an
  // admin edit at /admin/plans takes effect on the very next signup. PLANS
  // is the typed fallback when the DB read fails — same structural shape.
  const dbPlan = await getPlan(planKey);
  // A plan's price is the total for its whole period (845 for one month,
  // 8,450 for a year, 34,999 once for lifetime).
  const planAmount = dbPlan?.priceEgp ?? PLANS[planKey]?.priceEgp ?? 0;
  const planPurchasable =
    dbPlan?.purchasable ?? PLANS[planKey]?.purchasable ?? false;
  if (!planPurchasable || planAmount <= 0) {
    return NextResponse.json({ error: "باقة غير صالحة" }, { status: 400 });
  }

  // Founder lifetime licences are capped.
  if (planKey === "lifetime" && (await countActiveLifetimeSubscriptions()) >= LIFETIME_FOUNDER_CAP) {
    return NextResponse.json(
      { error: "انتهت رخص مدى الحياة للمؤسسين." },
      { status: 409 },
    );
  }

  // Make sure a subscription row exists (handles legacy tenants that signed
  // up before the billing tables existed).
  await ensureSubscription(r.ctx.tenantId);

  // Look up tenant + actor info Paymob's billing form requires.
  const [tenant] = await withTenant(r.ctx.tenantId, (tx) =>
    tx
    .select({ name: tenants.name })
    .from(tenants)
    .where(eq(tenants.id, r.ctx.tenantId))
    .limit(1),
  );
  const [actor] = await db
    .select({ email: users.email, name: users.name })
    .from(users)
    .where(eq(users.id, r.ctx.userId))
    .limit(1);
  const [member] = await withTenant(r.ctx.tenantId, (tx) =>
    tx
    .select({ phone: tenantMembers.phone, displayName: tenantMembers.displayName })
    .from(tenantMembers)
    .where(eq(tenantMembers.userId, r.ctx.userId))
    .limit(1),
  );

  const customerName = member?.displayName ?? actor?.name ?? tenant?.name ?? "Customer";
  const customerEmail = actor?.email ?? "no-reply@matgary.local";

  if (provider === "easykash") {
    const customerReference = buildCustomerReference(r.ctx.tenantId, planKey);
    const origin = publicOrigin(req);
    const ek = await createEasyKashPayment({
      amountEgp: planAmount,
      customerReference,
      name: customerName,
      email: customerEmail,
      mobile: toLocalMobile(member?.phone) ?? "01000000000",
      redirectUrl: `${origin}/billing?payment=return`,
    });
    if (!ek.ok) {
      console.warn("[billing] easykash create failed:", ek.error);
      return NextResponse.json(
        {
          error: "تعذر فتح صفحة الدفع، حاول لاحقاً.",
          // Provider's reply, for debugging outside production only.
          ...(process.env.NODE_ENV !== "production" ? { detail: ek.error } : {}),
        },
        { status: 502 },
      );
    }
    await recordPendingAttempt({
      tenantId: r.ctx.tenantId,
      paymobOrderId: customerReference,
      amountEgp: planAmount,
      planKey,
      provider: "easykash",
    });
    logActivity({
      tenantId: r.ctx.tenantId,
      actorUserId: r.ctx.userId,
      action: "billing.checkout_started",
      category: "settings",
      metadata: { plan: planKey, amountEgp: planAmount, provider: "easykash" },
    });
    // Same response key as Paymob so web + mobile clients need no change.
    return NextResponse.json({ iframeUrl: ek.redirectUrl });
  }

  const result = await createCheckout({
    tenantId: r.ctx.tenantId,
    amountEgp: planAmount,
    planKey,
    customer: {
      email: actor?.email ?? "no-reply@matgary.local",
      firstName: member?.displayName ?? actor?.name ?? tenant?.name ?? "Customer",
      lastName: tenant?.name ?? "TheStoro",
      phone: member?.phone ?? "+201000000000",
    },
  });

  if (!result.ok) {
    const reason =
      result.error.kind === "not_configured"
        ? "بوابة الدفع غير مهيأة بعد."
        : "تعذر فتح صفحة الدفع، حاول لاحقاً.";
    console.warn("[billing] paymob createCheckout failed:", result.error);
    return NextResponse.json({ error: reason }, { status: 502 });
  }

  await recordPendingAttempt({
    tenantId: r.ctx.tenantId,
    paymobOrderId: result.paymobOrderId,
    amountEgp: planAmount,
    planKey,
    provider: "paymob",
  });

  logActivity({
    tenantId: r.ctx.tenantId,
    actorUserId: r.ctx.userId,
    action: "billing.checkout_started",
    category: "settings",
    metadata: { plan: planKey, amountEgp: planAmount },
  });

  return NextResponse.json({ iframeUrl: result.iframeUrl });
}

/** EasyKash expects a local Egyptian number (01xxxxxxxxx). */
function toLocalMobile(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  if (/^201\d{9}$/.test(digits)) return `0${digits.slice(2)}`;
  if (/^01\d{9}$/.test(digits)) return digits;
  return null;
}

/**
 * The address the owner is actually using, for the "back from payment" link.
 * req.nextUrl.origin is the bind address in standalone/dev (`0.0.0.0`), which
 * payment providers reject — prefer NEXT_PUBLIC_APP_URL, then the proxy /
 * Host headers.
 */
function publicOrigin(req: NextRequest): string {
  // PAYMENT_RETURN_BASE_URL wins: payment providers reject IP-address links,
  // and the phone app reaches a dev server by IP (e.g. 192.168.1.4).
  const configured = process.env.PAYMENT_RETURN_BASE_URL || process.env.NEXT_PUBLIC_APP_URL;
  if (configured) return configured.replace(/\/+$/, "");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? req.nextUrl.host;
  const proto =
    req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
    (/^(localhost|127\.0\.0\.1)(:|$)/.test(host) ? "http" : "https");
  return `${proto}://${host}`;
}
