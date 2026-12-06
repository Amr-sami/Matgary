import { and, desc, eq, ne, sql } from "drizzle-orm";
import { db, withTenant } from "@/lib/db";
import { paymentAttempts, subscriptions } from "@/lib/db/schema";
import type { SubscriptionRow, PaymentAttemptRow } from "@/lib/db/schema";
import { logger } from "@/lib/logger";
import {
  PAYMENT_GRACE_DAYS,
  PLANS,
  type PlanKey,
  periodEndFrom,
  trialEndsFromNow,
} from "@/lib/payments/plans";

// Subscription state machine helpers. We touch this table from three places:
//
//  1. signup            → ensureSubscription(tenantId) creates the trial row.
//  2. /billing checkout → markPending() + a payment_attempt placeholder.
//  3. paymob webhook    → settleAttempt(succeeded|failed) updates everything.
//
// All reads go through the cached view (resolveSubscription); the JWT-callback
// cache (lib/auth.ts) is invalidated whenever status changes.

export type SubscriptionStatus =
  | "trialing"
  | "active"
  | "past_due"
  | "cancelled"
  | "expired";

export interface SubscriptionDto {
  tenantId: string;
  plan: PlanKey;
  status: SubscriptionStatus;
  trialEndsAt: Date;
  currentPeriodEndsAt: Date | null;
  cancelledAt: Date | null;
  amountEgp: number | null;
  /** True when the tenant should still have full access right now. */
  isAccessActive: boolean;
  daysLeftInTrial: number | null;
}

function rowToDto(row: SubscriptionRow): SubscriptionDto {
  const status = row.status as SubscriptionStatus;
  const now = Date.now();
  const trialEnd = row.trialEndsAt.getTime();
  const periodEnd = row.currentPeriodEndsAt?.getTime() ?? null;

  // "Access active" is the truth function the middleware reads. We grant
  // access while:
  //   - trialing AND inside the trial window
  //   - active AND inside the current period
  //   - past_due AND inside the 7-day grace
  //   - cancelled AND still inside the period the user paid for
  let isAccessActive = false;
  if (status === "trialing" && trialEnd > now) isAccessActive = true;
  else if (status === "active" && periodEnd != null && periodEnd > now)
    isAccessActive = true;
  else if (status === "past_due" && periodEnd != null) {
    const grace = periodEnd + PAYMENT_GRACE_DAYS * 24 * 60 * 60 * 1000;
    if (grace > now) isAccessActive = true;
  } else if (status === "cancelled" && periodEnd != null && periodEnd > now)
    isAccessActive = true;

  let daysLeftInTrial: number | null = null;
  if (status === "trialing") {
    const ms = Math.max(0, trialEnd - now);
    daysLeftInTrial = Math.ceil(ms / (24 * 60 * 60 * 1000));
  }

  return {
    tenantId: row.tenantId,
    plan: row.plan as PlanKey,
    status,
    trialEndsAt: row.trialEndsAt,
    currentPeriodEndsAt: row.currentPeriodEndsAt ?? null,
    cancelledAt: row.cancelledAt ?? null,
    amountEgp: row.amountEgp ? Number(row.amountEgp) : null,
    isAccessActive,
    daysLeftInTrial,
  };
}

/**
 * Idempotent: creates the trial row if missing. Called from signup and from
 * the middleware as a safety net for legacy tenants that pre-date this code.
 */
export async function ensureSubscription(tenantId: string): Promise<SubscriptionDto> {
  return withTenant(tenantId, async (tx) => {
    const [existing] = await tx
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.tenantId, tenantId))
      .limit(1);
    if (existing) return rowToDto(existing);

    const [created] = await tx
      .insert(subscriptions)
      .values({
        tenantId,
        plan: "trial",
        status: "trialing",
        trialEndsAt: trialEndsFromNow(),
      })
      .returning();
    return rowToDto(created);
  });
}

export async function getSubscription(
  tenantId: string,
): Promise<SubscriptionDto | null> {
  return withTenant(tenantId, async (tx) => {
    const [row] = await tx
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.tenantId, tenantId))
      .limit(1);
    return row ? rowToDto(row) : null;
  });
}

/**
 * Edge-runtime variant: we cannot use `withTenant` in middleware because it
 * runs Drizzle, which pulls postgres-js (Node-only). The middleware reaches
 * for Postgres directly via a global pool? — no, we keep middleware purely
 * about JWT + cache, and gate trial expiration via JWT claims set in the
 * jwt callback. This helper is the writer side; the middleware just reads
 * the claim.
 */
export async function recordPendingAttempt(input: {
  tenantId: string;
  paymobOrderId: string;
  amountEgp: number;
  /** The plan this checkout buys. Settlement takes the plan from HERE, never
   *  from the provider callback (SEC-16). */
  planKey: PlanKey;
  provider: "paymob" | "easykash";
}): Promise<{ id: string }> {
  return withTenant(input.tenantId, async (tx) => {
    const [row] = await tx
      .insert(paymentAttempts)
      .values({
        tenantId: input.tenantId,
        paymobOrderId: input.paymobOrderId,
        amountEgp: String(input.amountEgp),
        planKey: input.planKey,
        provider: input.provider,
        currency: "EGP",
        status: "pending",
      })
      .returning({ id: paymentAttempts.id });
    return { id: row.id };
  });
}

export interface SettleInput {
  /** Tenant the order reference claims. Only a HINT used to enter the right
   *  RLS context: settlement proceeds only if a pending attempt with this
   *  exact order reference exists in that tenant (registered server-side
   *  at checkout). A tampered hint finds nothing. */
  tenantId: string;
  /** Provider order reference we registered (Paymob order.id — HMAC-signed;
   *  EasyKash customerReference — HMAC-signed or inquiry-confirmed). */
  paymobOrderId: string;
  /** Provider transaction id; globally unique (payment_attempts_paymob_txn_idx). */
  paymobTransactionId: string;
  /** Verified amount the provider says was paid, in EGP. */
  paidAmountEgp: number;
  /** Verified currency, when the provider reports one (Paymob does). */
  currency?: string | null;
  /** Paymob charges exactly the registered amount; EasyKash may add its fee
   *  on top. "exact" requires paid == expected to the piaster, "at_least"
   *  requires paid >= expected. */
  amountRule: "exact" | "at_least";
  /** Optional: the plan the reference claims; must match the attempt's. */
  claimedPlanKey?: string | null;
  /** True = success path, False = failure path. */
  success: boolean;
  failureReason?: string | null;
  rawPayload: Record<string, unknown>;
}

export type SettleOutcome =
  | { kind: "settled"; status: "succeeded" | "failed"; planKey: PlanKey; amountEgp: number }
  | { kind: "duplicate" }
  | {
      kind: "rejected";
      reason: "unknown_order" | "plan_mismatch" | "amount_mismatch" | "currency_mismatch" | "invalid_plan";
    };

const toPiasters = (egp: number | string): number => Math.round(Number(egp) * 100);

/**
 * Settle one provider transaction against the payment attempt WE registered
 * at checkout (SEC-16 / SEC-17).
 *
 *  - Binding: the attempt is found by (tenant, order reference). Its row is
 *    the authority for tenant, plan and expected amount; callback fields are
 *    only checked against it. No attempt → rejected (we never mint a settled
 *    row from a callback).
 *  - Concurrency: the attempt row is locked FOR UPDATE and settled with a
 *    conditional `status = 'pending'` UPDATE; the subscription row is locked
 *    before its period is extended. Two concurrent callbacks (or callback +
 *    confirm) for one payment serialise and the second is a no-op.
 *  - Replay: a transaction id is globally unique; seeing it again — on any
 *    attempt, any tenant — is a no-op.
 */
/** The global UNIQUE index on payment_attempts.paymob_transaction_id (0083). */
export const TXN_UNIQUE_INDEX = "payment_attempts_paymob_txn_idx";

export async function settleAttempt(input: SettleInput): Promise<SettleOutcome> {
  try {
    return await settleAttemptTx(input);
  } catch (err) {
    // The global unique index on the transaction id caught a replay that the
    // tenant-scoped pre-check could not see (same txn id on another tenant).
    // M-5: only a violation of THAT index means "seen before"; any other
    // unique violation is a real error and must not be swallowed as a
    // harmless duplicate (a paid order would silently stay unactivated).
    const pgErr = [err, (err as { cause?: unknown })?.cause].find(
      (e): e is { code?: string; constraint?: string; constraint_name?: string } =>
        (e as { code?: string })?.code === "23505",
    );
    if (pgErr) {
      const constraint = pgErr.constraint ?? pgErr.constraint_name ?? null;
      if (constraint === TXN_UNIQUE_INDEX) {
        // Normally a cross-tenant replay of one provider transaction. Logged
        // at error level so a provider reusing ids (or a bad fallback id)
        // is visible instead of looking like a quiet no-op.
        logger.error({
          event: "payments.settle.txn_id_conflict",
          tenantId: input.tenantId,
          orderRef: input.paymobOrderId,
          success: input.success,
        });
        return { kind: "duplicate" };
      }
    }
    throw err;
  }
}

async function settleAttemptTx(input: SettleInput): Promise<SettleOutcome> {
  return withTenant(input.tenantId, async (tx) => {
    // 0. Serialise every settlement of this tenant on its subscription row.
    //    Under READ COMMITTED each later statement takes a fresh snapshot,
    //    so a settlement that waited here sees what the winner committed.
    const [sub] = await tx
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.tenantId, input.tenantId))
      .limit(1)
      .for("update");

    // 1. Replay of a transaction we already recorded → no-op.
    const [seen] = await tx
      .select({ id: paymentAttempts.id })
      .from(paymentAttempts)
      .where(eq(paymentAttempts.paymobTransactionId, input.paymobTransactionId))
      .limit(1);
    if (seen) return { kind: "duplicate" } as const;

    // 2. The attempt(s) registered at checkout for this order, locked.
    const attempts = await tx
      .select()
      .from(paymentAttempts)
      .where(
        and(
          eq(paymentAttempts.tenantId, input.tenantId),
          eq(paymentAttempts.paymobOrderId, input.paymobOrderId),
        ),
      )
      .orderBy(desc(paymentAttempts.attemptedAt))
      .for("update");
    if (attempts.length === 0) return { kind: "rejected", reason: "unknown_order" } as const;
    // An order that was already paid is never credited again.
    if (attempts.some((a) => a.status === "succeeded")) return { kind: "duplicate" } as const;
    // The pending row; or — Paymob lets the payer retry a declined card on
    // the same order, which arrives as a NEW transaction — the latest
    // failed/abandoned row, whose authoritative fields a new row copies.
    const pending = attempts.find((a) => a.status === "pending");
    const template = pending ?? attempts[0];

    const planKey = template.planKey as PlanKey | null;
    if (!planKey || !PLANS[planKey]) return { kind: "rejected", reason: "invalid_plan" } as const;
    if (input.claimedPlanKey != null && input.claimedPlanKey !== planKey) {
      return { kind: "rejected", reason: "plan_mismatch" } as const;
    }
    if (input.currency != null && input.currency.toUpperCase() !== (template.currency ?? "EGP").toUpperCase()) {
      return { kind: "rejected", reason: "currency_mismatch" } as const;
    }
    const expected = toPiasters(template.amountEgp);
    const paid = toPiasters(input.paidAmountEgp);
    // A failed transaction carries no money to check; a success must pay
    // what we asked for.
    if (input.success && (input.amountRule === "exact" ? paid !== expected : paid < expected)) {
      return { kind: "rejected", reason: "amount_mismatch" } as const;
    }

    const newStatus = input.success ? "succeeded" : "failed";
    const settledAt = new Date();
    if (pending) {
      const flipped = await tx
        .update(paymentAttempts)
        .set({
          status: newStatus,
          paymobTransactionId: input.paymobTransactionId,
          failureReason: input.failureReason ?? null,
          rawPayload: input.rawPayload,
          settledAt,
        })
        .where(and(eq(paymentAttempts.id, pending.id), eq(paymentAttempts.status, "pending")))
        .returning({ id: paymentAttempts.id });
      if (flipped.length === 0) return { kind: "duplicate" } as const;
    } else {
      await tx.insert(paymentAttempts).values({
        tenantId: input.tenantId,
        paymobOrderId: input.paymobOrderId,
        paymobTransactionId: input.paymobTransactionId,
        amountEgp: template.amountEgp,
        planKey,
        provider: template.provider,
        currency: template.currency,
        status: newStatus,
        failureReason: input.failureReason ?? null,
        rawPayload: input.rawPayload,
        settledAt,
      });
    }

    // 3. Update subscription state (row locked in step 0).
    const planAmount = Number(template.amountEgp);
    if (input.success) {
      // Checkouts the owner opened and never finished are not "awaiting
      // confirmation" any more once a payment went through.
      await tx
        .update(paymentAttempts)
        .set({ status: "abandoned", settledAt })
        .where(
          and(
            eq(paymentAttempts.tenantId, input.tenantId),
            eq(paymentAttempts.status, "pending"),
            ne(paymentAttempts.paymobOrderId, input.paymobOrderId),
          ),
        );
      // Paying early never loses days: a still-running paid period — or the
      // free trial — is extended from its end, not from today.
      const now = new Date();
      const runningEnd =
        sub?.status === "active" && sub.currentPeriodEndsAt && sub.currentPeriodEndsAt > now
          ? sub.currentPeriodEndsAt
          : sub?.status === "trialing" && sub.trialEndsAt > now
            ? sub.trialEndsAt
            : null;
      const periodStart = runningEnd ?? now;
      const periodEnd = periodEndFrom(periodStart, PLANS[planKey]?.periodMonths ?? 1);
      await tx
        .update(subscriptions)
        .set({
          plan: planKey,
          status: "active",
          currentPeriodStart: periodStart,
          currentPeriodEndsAt: periodEnd,
          paymobLastOrderId: input.paymobOrderId,
          amountEgp: String(planAmount),
          updatedAt: new Date(),
        })
        .where(eq(subscriptions.tenantId, input.tenantId));
    } else if (sub && sub.status === "active") {
      // Failed payment — only flip to past_due if the tenant was already on
      // an active paid plan. A failed first payment should leave them in
      // 'trialing' so they can retry without losing access.
      await tx
        .update(subscriptions)
        .set({ status: "past_due", updatedAt: new Date() })
        .where(eq(subscriptions.tenantId, input.tenantId));
    }
    return { kind: "settled", status: newStatus, planKey, amountEgp: planAmount } as const;
  });
}

export async function listPaymentAttempts(
  tenantId: string,
  limit = 30,
): Promise<PaymentAttemptRow[]> {
  return withTenant(tenantId, async (tx) => {
    return tx
      .select()
      .from(paymentAttempts)
      .where(eq(paymentAttempts.tenantId, tenantId))
      .orderBy(desc(paymentAttempts.attemptedAt))
      .limit(limit);
  });
}

/**
 * Owner cancels — keep them on the plan until end of paid period; flip status
 * so the renewal logic doesn't auto-charge again.
 */
export async function cancelSubscription(tenantId: string): Promise<void> {
  await withTenant(tenantId, async (tx) => {
    await tx
      .update(subscriptions)
      .set({ status: "cancelled", cancelledAt: new Date(), updatedAt: new Date() })
      .where(eq(subscriptions.tenantId, tenantId));
  });
}

// Re-exported just so the activity log import path stays flat.
export type { PaymentAttemptRow };


/** Founder lifetime licences sold so far, across all stores (0073). */
export async function countActiveLifetimeSubscriptions(): Promise<number> {
  const res = (await db.execute(sql`select lifetime_licences_sold() as n`)) as unknown;
  const rows = Array.isArray(res) ? res : ((res as { rows?: unknown[] }).rows ?? []);
  return Number((rows[0] as { n?: number | string } | undefined)?.n ?? 0);
}
