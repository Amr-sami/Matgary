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
 *    it_renewals: never touched by the app pool → ALL revoked.
 *  - platform_plans (lib/plans.ts, billing pages) and platform_broadcasts
 *    (lib/broadcasts.ts): READ only → INSERT/UPDATE/DELETE revoked.
 *  - pg_stat_statements: granted to the app in 0039, used by no code, shows
 *    every tenant's query text → revoked.
 *  - tenants, subscriptions, users, accounts, sessions, verification_tokens:
 *    written by app flows (signup, settings, billing settlement, auth) →
 *    kept; tenants/subscriptions are row-scoped by RLS (0013, 0082).
 * The admin role keeps admin_audit_log append-only (INSERT + SELECT).
 */
export const ROLE_PRIVILEGE_SQL: readonly string[] = [
  `DO $$ BEGIN
     IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_ROLE}') THEN
       REVOKE ALL ON TABLE admins, admin_sessions, admin_password_history, admin_audit_log, it_renewals FROM ${APP_ROLE};
       REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE platform_plans, platform_broadcasts FROM ${APP_ROLE};
       GRANT SELECT ON TABLE platform_plans, platform_broadcasts TO ${APP_ROLE};
       IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'pg_stat_statements') THEN
         REVOKE ALL ON pg_stat_statements FROM ${APP_ROLE};
       END IF;
     END IF;
     IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ADMIN_ROLE}') THEN
       REVOKE UPDATE, DELETE, TRUNCATE ON TABLE admin_audit_log FROM ${ADMIN_ROLE};
     END IF;
   END $$;`,
];
