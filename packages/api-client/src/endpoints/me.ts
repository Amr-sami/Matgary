import type { ApiClient } from "../http";
import type { MeResponse } from "../types";

/**
 * Digital collections feature flags for the active branch (03 §B.14), sent as
 * `features` on GET /api/v1/me and GET /api/collections/config. A missing
 * object (an older server) reads as all-false.
 */
export interface CollectionsFeatures {
  /** COLLECTIONS_ENABLED admits the shop AND the branch switch is on. */
  collections: boolean;
  collectionsIngest: boolean;
  collectionsAutoConfirm: boolean;
  collectionsProviders: boolean;
  /** COLLECTIONS_ENABLED admits the shop (ignores the branch switch): the
   *  settings tile shows, so the owner can turn the branch on. */
  collectionsAvailable: boolean;
}

/**
 * Identity, tenant, active branch, switchable branches and EFFECTIVE
 * permissions in one call — the app's session bootstrap.
 */
export async function getMe(client: ApiClient): Promise<MeResponse> {
  return client.request<MeResponse>("/api/v1/me");
}

/**
 * Persist the caller's preferred UI locale. Writes to `users.locale`; the
 * notification dispatcher reads from the same column, so push/email copy
 * from this point forward renders in the new language. Fire-and-forget on
 * mobile — a transient network failure must not block the UI from switching.
 */
export async function updateLocale(
  client: ApiClient,
  locale: "ar" | "en",
): Promise<{ ok: true; locale: "ar" | "en" }> {
  return client.request<{ ok: true; locale: "ar" | "en" }>("/api/account/locale", {
    method: "PATCH",
    body: { locale },
    noBranch: true,
  });
}

// ---------------------------------------------------------------------------
// Billing — the owner's subscription, the sellable plans and the Paymob
// checkout hand-off. Lives next to /me because /api/billing/me is the one
// other read the server answers under the SUBSCRIPTION_REQUIRED wall.
// ---------------------------------------------------------------------------

export type SubscriptionStatus =
  | "trialing"
  | "active"
  | "past_due"
  | "cancelled"
  | "expired";

export type PaymentAttemptStatus = "pending" | "succeeded" | "failed";

/** One row of the tenant's Paymob attempt log (newest first, ≤30). */
export interface PaymentAttempt {
  id: string;
  paymobOrderId: string | null;
  amountEgp: number;
  status: PaymentAttemptStatus | string;
  failureReason: string | null;
  /** ISO. */
  attemptedAt: string;
  /** ISO; null while pending. */
  settledAt: string | null;
}

/**
 * GET /api/billing/me — the subscription row spread flat, plus whether the
 * server has Paymob credentials at all (`paymobConfigured=false` means the
 * subscribe route answers 503 and the app must not offer checkout).
 */
export interface BillingMe {
  tenantId: string;
  plan: string;
  status: SubscriptionStatus | string;
  trialEndsAt: string | null;
  currentPeriodEndsAt: string | null;
  cancelledAt: string | null;
  /** null for legacy/trial rows (rowToDto: `row.amountEgp ? Number(...) : null`). */
  amountEgp: number | null;
  isAccessActive: boolean;
  daysLeftInTrial: number | null;
  paymobConfigured: boolean;
  history: PaymentAttempt[];
}

/**
 * GET /api/plans (public) — platform_plans as edited at /admin/plans. Both
 * languages ride side by side; the caller picks the sibling for its locale.
 */
export interface BillingPlan {
  key: string;
  labelAr: string;
  labelEn: string;
  taglineAr: string;
  taglineEn: string;
  monthlyEgp: number;
  purchasable: boolean;
  featuresAr: string[];
  featuresEn: string[];
  /** Months one payment covers; 0 = lifetime (server 0072+). */
  periodMonths?: number;
  /** Total charged for the period, EGP. */
  priceEgp?: number;
  /** Honest struck-through price (845 × months; 1,200 for the monthly plan). */
  listPriceEgp?: number | null;
  /** "popular" | "best" | "founder" */
  badge?: string | null;
}

/** The plans `POST /api/billing/subscribe` accepts (zod enum): one product,
 *  six billing periods. */
export type PurchasablePlanKey = "m1" | "m3" | "m6" | "m12" | "m24" | "lifetime";

export async function getBilling(client: ApiClient): Promise<BillingMe> {
  return client.request<BillingMe>("/api/billing/me");
}

export async function listPlans(client: ApiClient): Promise<BillingPlan[]> {
  const res = await client.request<{ data: BillingPlan[] }>("/api/plans", {
    auth: false,
  });
  return res.data;
}

/**
 * POST /api/billing/subscribe — runs the 3-step Paymob handshake server-side
 * and returns the HOSTED checkout page (`accept.paymob.com/…/iframes/<id>?
 * payment_token=…`). The web sets `window.location.href` to it; a native
 * client opens it in the system browser. Paymob bounces the user back to the
 * configured success/failure URL and the webhook settles the attempt, so the
 * caller must re-read `getBilling` when the app regains focus.
 *
 * Owner-only (403 otherwise); 503 while `PAYMOB_*` is unset; 502 when Paymob
 * itself refused.
 */
export async function startCheckout(
  client: ApiClient,
  // `string & {}` keeps the literal for autocomplete while letting the plan
  // list (server data) drive what is offered — the route 400s an unknown key.
  plan: PurchasablePlanKey | (string & {}),
): Promise<{ iframeUrl: string }> {
  return client.request<{ iframeUrl: string }>("/api/billing/subscribe", {
    method: "POST",
    body: { plan },
  });
}

/**
 * POST /api/billing/pay-link — the app never sells (App Store / Play rules):
 * this emails the store owner a pay link with `plan` pre-selected, to finish
 * on the web (EasyKash). Returns the masked address it went to.
 *
 * Owner-only (403); 429 after 5 per hour; 502 when the email didn't go out.
 */
export async function requestPayLink(
  client: ApiClient,
  plan?: PurchasablePlanKey | (string & {}),
): Promise<{ sentTo: string }> {
  return client.request<{ sentTo: string }>("/api/billing/pay-link", {
    method: "POST",
    body: plan ? { plan } : {},
    noBranch: true,
  });
}
