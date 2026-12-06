// Database role configuration shared by lib/db/migrate.ts and its tests.
//
// SEC-19:
//  - The BYPASSRLS admin role (matgary_admin) used to default to the
//    password "matgary_admin" when ADMIN_DB_PASSWORD was unset — in
//    production too. Production now refuses; dev keeps the convenience value.
//  - The application role (matgary_app) is granted DML on ALL tables by
//    infra/init-postgres*.sh (and default privileges). It has no business
//    writing platform-admin tables: the privilege policy below takes back
//    what the app pool provably never uses. It is applied by migration 0084
//    and re-applied after every migrate run, so a restore that re-runs the
//    blanket GRANTs (infra/restore.sh, init scripts) is corrected by the next
//    deploy.

export const ADMIN_ROLE = "matgary_admin";
export const APP_ROLE = "matgary_app";
const MIN_PROD_PASSWORD_LENGTH = 16;

export function resolveAdminDbPassword(env: NodeJS.ProcessEnv = process.env): string {
  const pw = env.ADMIN_DB_PASSWORD;
  if (env.NODE_ENV === "production") {
    if (!pw) {
      throw new Error(
        "ADMIN_DB_PASSWORD must be set when NODE_ENV=production — refusing to provision the " +
          "BYPASSRLS role matgary_admin with a default password.",
      );
    }
    if (pw.length < MIN_PROD_PASSWORD_LENGTH || pw === "matgary_admin") {
      throw new Error(
        `ADMIN_DB_PASSWORD is too weak for production (min ${MIN_PROD_PASSWORD_LENGTH} chars, not the dev default).`,
      );
    }
    return pw;
  }
  return pw || "matgary_admin";
}

/**
 * Least-privilege policy for the app role, as idempotent SQL.
 *
 * Mapped from every app-pool (lib/db `db` / withTenant) access in app/ and
 * lib/ outside lib/admin, app/admin and app/api/admin (which use the admin
 * pool):
 *  - admins, admin_sessions, admin_password_history, admin_audit_log,
 *    admin_mfa_enrollment_codes,
 *    it_renewals: never touched by the app pool → ALL revoked.
 *  - platform_plans (lib/plans.ts, billing pages) and platform_broadcasts
 *    (lib/broadcasts.ts): READ only → INSERT/UPDATE/DELETE revoked.
 *  - pg_stat_statements: granted to the app in 0039, used by no code, shows
 *    every tenant's query text → revoked.
 *  - tenants, subscriptions, users, accounts, sessions, verification_tokens:
 *    written by app flows (signup, settings, billing settlement, auth) →
 *    kept; tenants/subscriptions are row-scoped by RLS (0013, 0082, 0088).
 *  - SEC-19 residual (0088): UPDATE on tenants/subscriptions is column-level,
 *    limited to what an app flow writes (verified call sites):
 *      tenants:       name (settings.ts shop name), slug (team.ts rename),
 *                     deletion_scheduled_at (tenant-deletion.ts)
 *      subscriptions: plan, status, current_period_start,
 *                     current_period_ends_at, cancelled_at, amount_egp,
 *                     paymob_last_order_id, updated_at (subscriptions.ts)
 *    suspended_*, is_demo, demo_*, trial_ends_at, paymob_customer_id stay
 *    admin-pool only. The app never deletes a subscription (tenant deletion
 *    cascades as the owner) → DELETE/TRUNCATE revoked.
 *  - sale_exceptions is append-only for the app (0085): re-asserted here so
 *    a restore that re-runs the blanket GRANT cannot hand back UPDATE/DELETE.
 * The admin role keeps admin_audit_log append-only (INSERT + SELECT).
 */
export const ROLE_PRIVILEGE_SQL: readonly string[] = [
  `DO $$ BEGIN
     IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_ROLE}') THEN
       REVOKE ALL ON TABLE admins, admin_sessions, admin_password_history, admin_audit_log, it_renewals, admin_mfa_enrollment_codes FROM ${APP_ROLE};
       REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE platform_plans, platform_broadcasts FROM ${APP_ROLE};
       GRANT SELECT ON TABLE platform_plans, platform_broadcasts TO ${APP_ROLE};
       IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'pg_stat_statements') THEN
         REVOKE ALL ON pg_stat_statements FROM ${APP_ROLE};
       END IF;
     END IF;
     IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_ROLE}') THEN
       REVOKE UPDATE, TRUNCATE ON TABLE tenants FROM ${APP_ROLE};
       GRANT UPDATE (name, slug, deletion_scheduled_at) ON TABLE tenants TO ${APP_ROLE};
       REVOKE UPDATE, DELETE, TRUNCATE ON TABLE subscriptions FROM ${APP_ROLE};
       GRANT UPDATE (plan, status, current_period_start, current_period_ends_at,
                     cancelled_at, amount_egp, paymob_last_order_id, updated_at)
         ON TABLE subscriptions TO ${APP_ROLE};
       IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'sale_exceptions' AND relkind = 'r') THEN
         GRANT SELECT, INSERT ON TABLE sale_exceptions TO ${APP_ROLE};
         REVOKE UPDATE, DELETE, TRUNCATE ON TABLE sale_exceptions FROM ${APP_ROLE};
       END IF;
     END IF;
     IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ADMIN_ROLE}') THEN
       REVOKE UPDATE, DELETE, TRUNCATE ON TABLE admin_audit_log FROM ${ADMIN_ROLE};
     END IF;
   END $$;`,
];
