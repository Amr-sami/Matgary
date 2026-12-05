// IT dashboard — who installed the app, and the money (EasyKash / Paymob).
//
// Installs come from auth_devices: every mobile sign-in mints a device row
// carrying the app's install_id; refresh-token rotation adds rows with the
// same install_id, so rows are grouped per install (or per user + device
// name for legacy rows without one). Google Play's own reports never name
// the person — this is the only place an install has an email attached.
//
// Payments come from payment_attempts (one row per checkout, 'pending' →
// 'succeeded' / 'failed'; EasyKash references are `<tenantId>_…`) and
// subscriptions. Demo tenants (tenants.is_demo) are excluded everywhere.

import { sql } from "drizzle-orm";
import { getAdminDb } from "./db";

const rowsOf = <T,>(r: unknown): T[] => (Array.isArray(r) ? (r as T[]) : ((r as { rows?: T[] }).rows ?? []));

export interface InstallRow {
  email: string;
  name: string | null;
  store: string | null;
  role: string | null;
  platform: string;
  appVersion: string | null;
  deviceName: string | null;
  firstSeen: string;
  lastSeen: string | null;
  active: boolean;
  demo: boolean;
}

export async function listInstalls(limit = 300): Promise<InstallRow[]> {
  const db = getAdminDb();
  const rows = rowsOf<{
    email: string;
    name: string | null;
    store: string | null;
    role: string | null;
    platform: string;
    app_version: string | null;
    device_name: string | null;
    first_seen: string;
    last_seen: string | null;
    active: boolean;
    demo: boolean;
  }>(
    await db.execute(sql`
      WITH d AS (
        SELECT ad.*,
               coalesce(ad.install_id, ad.user_id::text || ':' || coalesce(ad.device_name, ad.platform)) AS install_key
          FROM auth_devices ad
         WHERE ad.platform IN ('ios', 'android')
      ),
      g AS (
        SELECT install_key,
               (array_agg(user_id ORDER BY created_at DESC))[1] AS user_id,
               (array_agg(tenant_id ORDER BY created_at DESC))[1] AS tenant_id,
               (array_agg(platform ORDER BY created_at DESC))[1] AS platform,
               (array_agg(app_version ORDER BY created_at DESC) FILTER (WHERE app_version IS NOT NULL))[1] AS app_version,
               (array_agg(device_name ORDER BY created_at DESC) FILTER (WHERE device_name IS NOT NULL))[1] AS device_name,
               min(created_at) AS first_seen,
               max(coalesce(last_used_at, created_at)) AS last_seen,
               bool_or(revoked_at IS NULL AND expires_at > now()) AS active
          FROM d
         GROUP BY install_key
      )
      SELECT u.email, u.name, t.name AS store, m.role,
             g.platform, g.app_version, g.device_name,
             g.first_seen::text AS first_seen, g.last_seen::text AS last_seen,
             coalesce(g.active, false) AS active,
             coalesce(t.is_demo, false) AS demo
        FROM g
        JOIN users u ON u.id = g.user_id
        LEFT JOIN tenants t ON t.id = g.tenant_id
        LEFT JOIN tenant_members m ON m.tenant_id = g.tenant_id AND m.user_id = g.user_id
       ORDER BY g.first_seen DESC
       LIMIT ${limit}
    `),
  );
  return rows.map((r) => ({
    email: r.email,
    name: r.name,
    store: r.store,
    role: r.role,
    platform: r.platform,
    appVersion: r.app_version,
    deviceName: r.device_name,
    firstSeen: r.first_seen,
    lastSeen: r.last_seen,
    active: !!r.active,
    demo: !!r.demo,
  }));
}

export interface PaymentRow {
  store: string;
  ownerEmail: string | null;
  amountEgp: number;
  status: string;
  provider: "easykash" | "paymob";
  failureReason: string | null;
  attemptedAt: string;
  settledAt: string | null;
}

export interface PaymentsSummary {
  collectedThisMonth: number;
  collectedLast30d: number;
  collectedAllTime: number;
  paymentsThisMonth: number;
  pending: { count: number; amount: number };
  failed30d: number;
  /** Paying stores now (active subscription on a paid plan, not demo). */
  payingStores: number;
  trialing: number;
  trialsEndingIn7d: number;
  expired: number;
  byPlan: { plan: string; status: string; count: number }[];
  monthly: { month: string; amount: number; count: number }[];
  recent: PaymentRow[];
}

export async function getPayments(): Promise<PaymentsSummary> {
  const db = getAdminDb();
  const [totals, subs, byPlan, monthly, recent] = await Promise.all([
    db.execute(sql`
      SELECT
        coalesce(sum(p.amount_egp::numeric) FILTER (WHERE p.status = 'succeeded' AND coalesce(p.settled_at, p.attempted_at) >= date_trunc('month', now())), 0) AS month_amt,
        count(*) FILTER (WHERE p.status = 'succeeded' AND coalesce(p.settled_at, p.attempted_at) >= date_trunc('month', now())) AS month_cnt,
        coalesce(sum(p.amount_egp::numeric) FILTER (WHERE p.status = 'succeeded' AND coalesce(p.settled_at, p.attempted_at) >= now() - interval '30 days'), 0) AS d30_amt,
        coalesce(sum(p.amount_egp::numeric) FILTER (WHERE p.status = 'succeeded'), 0) AS all_amt,
        count(*) FILTER (WHERE p.status = 'pending') AS pend_cnt,
        coalesce(sum(p.amount_egp::numeric) FILTER (WHERE p.status = 'pending'), 0) AS pend_amt,
        count(*) FILTER (WHERE p.status = 'failed' AND p.attempted_at >= now() - interval '30 days') AS failed30
        FROM payment_attempts p
        JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo
    `),
    db.execute(sql`
      SELECT
        count(*) FILTER (WHERE s.status = 'active' AND s.plan <> 'trial') AS paying,
        count(*) FILTER (WHERE s.status = 'trialing') AS trialing,
        count(*) FILTER (WHERE s.status = 'trialing' AND s.trial_ends_at BETWEEN now() AND now() + interval '7 days') AS ending7,
        count(*) FILTER (WHERE s.status IN ('expired', 'cancelled', 'past_due')
                            OR (s.status = 'trialing' AND s.trial_ends_at < now())) AS expired
        FROM subscriptions s
        JOIN tenants t ON t.id = s.tenant_id AND NOT t.is_demo
    `),
    db.execute(sql`
      SELECT s.plan, s.status, count(*)::int AS count
        FROM subscriptions s JOIN tenants t ON t.id = s.tenant_id AND NOT t.is_demo
       GROUP BY 1, 2 ORDER BY 3 DESC
    `),
    db.execute(sql`
      SELECT to_char(m, 'YYYY-MM') AS month,
             coalesce(sum(p.amount_egp::numeric), 0) AS amount,
             count(p.id) AS count
        FROM generate_series(date_trunc('month', now()) - interval '11 months', date_trunc('month', now()), interval '1 month') m
        LEFT JOIN (
          SELECT p.* FROM payment_attempts p JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo
           WHERE p.status = 'succeeded'
        ) p ON date_trunc('month', coalesce(p.settled_at, p.attempted_at)) = m
       GROUP BY m ORDER BY m
    `),
    db.execute(sql`
      SELECT t.name AS store,
             (SELECT u.email FROM tenant_members tm JOIN users u ON u.id = tm.user_id
               WHERE tm.tenant_id = t.id AND tm.role = 'owner' LIMIT 1) AS owner_email,
             p.amount_egp, p.status, p.failure_reason, p.paymob_order_id, p.paymob_transaction_id,
             p.attempted_at::text AS attempted_at, p.settled_at::text AS settled_at
        FROM payment_attempts p
        JOIN tenants t ON t.id = p.tenant_id AND NOT t.is_demo
       ORDER BY p.attempted_at DESC
       LIMIT 50
    `),
  ]);
  const t = rowsOf<Record<string, string | number>>(totals)[0]!;
  const s = rowsOf<Record<string, string | number>>(subs)[0]!;
  const n = (v: unknown) => Number(v ?? 0);
  return {
    collectedThisMonth: n(t.month_amt),
    collectedLast30d: n(t.d30_amt),
    collectedAllTime: n(t.all_amt),
    paymentsThisMonth: n(t.month_cnt),
    pending: { count: n(t.pend_cnt), amount: n(t.pend_amt) },
    failed30d: n(t.failed30),
    payingStores: n(s.paying),
    trialing: n(s.trialing),
    trialsEndingIn7d: n(s.ending7),
    expired: n(s.expired),
    byPlan: rowsOf<{ plan: string; status: string; count: number }>(byPlan).map((r) => ({ ...r, count: n(r.count) })),
    monthly: rowsOf<{ month: string; amount: string; count: string }>(monthly).map((r) => ({
      month: r.month,
      amount: n(r.amount),
      count: n(r.count),
    })),
    recent: rowsOf<{
      store: string;
      owner_email: string | null;
      amount_egp: string;
      status: string;
      failure_reason: string | null;
      paymob_order_id: string | null;
      paymob_transaction_id: string | null;
      attempted_at: string;
      settled_at: string | null;
    }>(recent).map((r) => ({
      store: r.store,
      ownerEmail: r.owner_email,
      amountEgp: n(r.amount_egp),
      status: r.status,
      // EasyKash references are "<tenantId>_<nonce>"; Paymob order ids are numeric.
      provider: r.paymob_order_id && r.paymob_order_id.includes("_") ? "easykash" : "paymob",
      failureReason: r.failure_reason,
      attemptedAt: r.attempted_at,
      settledAt: r.settled_at,
    })),
  };
}
