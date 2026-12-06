-- SEC-19 — the application role (matgary_app) loses the table privileges the
-- app pool provably never uses. infra/init-postgres*.sh grant DML on ALL
-- tables plus default privileges, so matgary_app could rewrite platform-admin
-- credentials, delete the admin audit log or edit plan prices. Mapping of
-- every app-pool access: lib/db/role-config.ts (the same policy is re-applied
-- by lib/db/migrate.ts after every run, so a restore that re-runs the blanket
-- GRANTs is corrected by the next deploy).
--
--  - admins, admin_sessions, admin_password_history, admin_audit_log,
--    it_renewals: admin pool only → ALL revoked from matgary_app.
--  - platform_plans, platform_broadcasts: read by the app → SELECT only.
--  - pg_stat_statements (0039): unused by code, exposes every tenant's query
--    text → revoked.
--  - admin_audit_log becomes append-only for matgary_admin too.
-- Guarded so it applies on databases where a role does not exist yet.

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'matgary_app') THEN
    REVOKE ALL ON TABLE admins, admin_sessions, admin_password_history, admin_audit_log, it_renewals FROM matgary_app;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE platform_plans, platform_broadcasts FROM matgary_app;
    GRANT SELECT ON TABLE platform_plans, platform_broadcasts TO matgary_app;
    IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'pg_stat_statements') THEN
      REVOKE ALL ON pg_stat_statements FROM matgary_app;
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'matgary_admin') THEN
    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE admin_audit_log FROM matgary_admin;
  END IF;
END $$;
