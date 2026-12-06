-- 0088 — SEC-18 residual (L-B3) and SEC-19 residual.
--
-- 1. tenants, tenant_members and auth_devices were fully readable AND
--    writable by matgary_app whenever app.tenant_id was unset (0082): any
--    bare-`db` query with a wrong filter could read or modify every store.
--    The "unset" branch is replaced by narrow, explicitly named scopes
--    (lib/db/index.ts):
--
--      app.tenant_id  set → that tenant's rows, all ops (unchanged).
--      app.user_id    set → tenant_members of that user (SELECT);
--                           auth_devices of that user (all ops).
--      app.token_hash set → the auth_devices row with that refresh-token hash
--                           (SELECT/UPDATE); the tenant owning the pay link /
--                           ingest device with that token hash (SELECT).
--      app.scope = 'tenant_directory' → tenants SELECT only (system crons).
--      nothing set        → no rows, no writes.
--
--    Creating a tenant: a BEFORE INSERT trigger enters the NEW tenant's own
--    context when none is set, so signup (and INSERT … RETURNING) works and
--    the creating transaction sees only the store it just made.
--
--    Cross-tenant existence checks that must stay possible pre-tenant answer
--    a boolean only, through SECURITY DEFINER functions:
--      tenant_slug_taken(text), auth_install_seen(text).
--
-- 2. SEC-19: column-level UPDATE for the app role on tenants/subscriptions —
--    only the columns an app flow writes. Suspension, demo flags, trial end
--    and the payment-customer id are admin-pool only. DELETE/TRUNCATE on
--    subscriptions revoked (the app never deletes one; tenant deletion
--    cascades as the table owner). Also re-applied by lib/db/role-config.ts.
--
-- Safety on a populated DB: policy/trigger/function DDL only — no rewrite,
-- no data change, no index build. Each statement needs a brief ACCESS
-- EXCLUSIVE lock on the three tables; lib/db/migrate.ts sets lock_timeout so
-- a busy table makes the run fail fast and retry instead of queueing traffic.

-- ── tenants ────────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "tenants_tenant_context" ON "tenants";
--> statement-breakpoint
CREATE POLICY "tenants_tenant_context" ON "tenants"
  FOR ALL
  USING ("id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS "tenants_directory_read" ON "tenants";
--> statement-breakpoint
CREATE POLICY "tenants_directory_read" ON "tenants"
  FOR SELECT
  USING (current_setting('app.scope', true) = 'tenant_directory');
--> statement-breakpoint
DROP POLICY IF EXISTS "tenants_token_lookup" ON "tenants";
--> statement-breakpoint
CREATE POLICY "tenants_token_lookup" ON "tenants"
  FOR SELECT
  USING (
    NULLIF(current_setting('app.token_hash', true), '') IS NOT NULL
    AND (
      "id" IN (SELECT l."tenant_id" FROM "billing_pay_links" l
                WHERE l."token_hash" = NULLIF(current_setting('app.token_hash', true), ''))
      OR "id" IN (SELECT d."tenant_id" FROM "collection_ingest_devices" d
                   WHERE d."token_hash" = NULLIF(current_setting('app.token_hash', true), ''))
    )
  );
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "tenants_enter_new_context"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF NULLIF(current_setting('app.tenant_id', true), '') IS NULL THEN
    PERFORM set_config('app.tenant_id', NEW.id::text, true);
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "tenants_enter_new_context" ON "tenants";
--> statement-breakpoint
CREATE TRIGGER "tenants_enter_new_context"
  BEFORE INSERT ON "tenants"
  FOR EACH ROW EXECUTE FUNCTION "tenants_enter_new_context"();
--> statement-breakpoint

-- ── tenant_members ─────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "tenant_members_tenant_context" ON "tenant_members";
--> statement-breakpoint
CREATE POLICY "tenant_members_tenant_context" ON "tenant_members"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_members_user_lookup" ON "tenant_members";
--> statement-breakpoint
CREATE POLICY "tenant_members_user_lookup" ON "tenant_members"
  FOR SELECT
  USING ("user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid);
--> statement-breakpoint

-- ── auth_devices ───────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "auth_devices_tenant_context" ON "auth_devices";
--> statement-breakpoint
CREATE POLICY "auth_devices_tenant_context" ON "auth_devices"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS "auth_devices_user_scope" ON "auth_devices";
--> statement-breakpoint
CREATE POLICY "auth_devices_user_scope" ON "auth_devices"
  FOR ALL
  USING ("user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK ("user_id" = NULLIF(current_setting('app.user_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS "auth_devices_token_lookup" ON "auth_devices";
--> statement-breakpoint
CREATE POLICY "auth_devices_token_lookup" ON "auth_devices"
  FOR SELECT
  USING ("refresh_token_hash" = NULLIF(current_setting('app.token_hash', true), ''));
--> statement-breakpoint
DROP POLICY IF EXISTS "auth_devices_token_update" ON "auth_devices";
--> statement-breakpoint
CREATE POLICY "auth_devices_token_update" ON "auth_devices"
  FOR UPDATE
  USING ("refresh_token_hash" = NULLIF(current_setting('app.token_hash', true), ''))
  WITH CHECK ("refresh_token_hash" = NULLIF(current_setting('app.token_hash', true), ''));
--> statement-breakpoint

-- ── boolean cross-tenant checks ────────────────────────────────────────────
CREATE OR REPLACE FUNCTION "tenant_slug_taken"(p_slug text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$ SELECT EXISTS (SELECT 1 FROM "tenants" WHERE "slug" = p_slug) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "auth_install_seen"(p_install_id text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$ SELECT EXISTS (SELECT 1 FROM "auth_devices" WHERE "install_id" = p_install_id) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "tenant_slug_taken"(text) FROM PUBLIC;
--> statement-breakpoint
REVOKE ALL ON FUNCTION "auth_install_seen"(text) FROM PUBLIC;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'matgary_app') THEN
    GRANT EXECUTE ON FUNCTION "tenant_slug_taken"(text) TO matgary_app;
    GRANT EXECUTE ON FUNCTION "auth_install_seen"(text) TO matgary_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'matgary_admin') THEN
    GRANT EXECUTE ON FUNCTION "tenant_slug_taken"(text) TO matgary_admin;
    GRANT EXECUTE ON FUNCTION "auth_install_seen"(text) TO matgary_admin;
  END IF;
END $$;
--> statement-breakpoint

-- ── SEC-19: column-level writes for the app role ───────────────────────────
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'matgary_app') THEN
    REVOKE UPDATE, TRUNCATE ON TABLE "tenants" FROM matgary_app;
    GRANT UPDATE ("name", "slug", "deletion_scheduled_at") ON TABLE "tenants" TO matgary_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON TABLE "subscriptions" FROM matgary_app;
    GRANT UPDATE ("plan", "status", "current_period_start", "current_period_ends_at",
                  "cancelled_at", "amount_egp", "paymob_last_order_id", "updated_at")
      ON TABLE "subscriptions" TO matgary_app;
  END IF;
END $$;
