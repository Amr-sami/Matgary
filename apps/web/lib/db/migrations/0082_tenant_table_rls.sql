-- SEC-18 — row-level security on every tenant-owned table that lacked it,
-- plus the informational policy fixes (H-07, H-08).
--
-- Policy shapes (STD = tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid,
-- which denies when the setting is unset OR empty):
--
--  A. STRICT  — ENABLE + FORCE, FOR ALL USING (STD) WITH CHECK (STD).
--     Every app-pool access runs inside withTenant (code adjusted where it
--     did not); cron / system writers set the tenant or use the admin pool.
--       ai_pending_actions, inventory_counts, inventory_count_lines,
--       inventory_count_reconciliations, employee_schedules,
--       tenant_report_settings, tenant_notification_overrides,
--       billing_reminders_sent (admin pool only), tenant_deletions
--       (gravestone written inside the dying tenant; readable only by admins).
--
--  B. STRICT + TOKEN LOOKUP — A, plus a SELECT-only policy admitting the one
--     row whose token_hash equals app.token_hash. The public pay page and
--     the ingest-device bearer auth look a row up by its secret before the
--     tenant is known (lib/db withTokenLookup sets only that setting).
--       billing_pay_links, collection_ingest_devices
--
--  C. TENANT CONTEXT (bootstrap tables) — tenants, tenant_members,
--     auth_devices are read BEFORE any tenant is known by login, refresh,
--     signup, invite, the JWT callback and cron tenant iteration, on the app
--     pool with no tenant set. Policy: when app.tenant_id is set, only that
--     tenant's rows; when it is unset, the bootstrap path keeps its explicit
--     filters (reviewed: lib/auth.ts, lib/api/native-*, lib/repo/team.ts,
--     app/api/v1/auth/*, crons). This closes the "forgotten WHERE inside a
--     tenant transaction" class (AI tools, repo code, exports) without
--     breaking the pre-tenant flows. Narrowing the unset branch to the
--     signed-in user (app.user_id) is the documented follow-up.
--
--  D. web_live_sessions — one presence row per user (PK user_id) whose
--     tenant_id moves when a multi-store user switches store. Visible to the
--     current tenant, or when the user is a member of it (so the upsert can
--     take the row over); written only for the current tenant.
--
--  E. Policies created without the NULLIF empty-setting guard (0059, 0060,
--     0061, 0064) are recreated with it. financial_categories keeps global
--     (NULL-tenant) system rows readable but no longer insertable/updatable/
--     deletable by the app role (its WITH CHECK admitted NULL tenant rows).
--
--  F. FORCE on the seven tables that had RLS enabled but not forced (H-08):
--     no effect while the superuser owns the tables, correct if ownership
--     ever moves to a non-superuser migration role.

ALTER TABLE "ai_pending_actions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "ai_pending_actions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "ai_pending_actions_tenant_isolation" ON "ai_pending_actions";
--> statement-breakpoint
CREATE POLICY "ai_pending_actions_tenant_isolation" ON "ai_pending_actions"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "inventory_counts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "inventory_counts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "inventory_counts_tenant_isolation" ON "inventory_counts";
--> statement-breakpoint
CREATE POLICY "inventory_counts_tenant_isolation" ON "inventory_counts"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "inventory_count_lines" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "inventory_count_lines" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "inventory_count_lines_tenant_isolation" ON "inventory_count_lines";
--> statement-breakpoint
CREATE POLICY "inventory_count_lines_tenant_isolation" ON "inventory_count_lines"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "inventory_count_reconciliations" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "inventory_count_reconciliations" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "inventory_count_reconciliations_tenant_isolation" ON "inventory_count_reconciliations";
--> statement-breakpoint
CREATE POLICY "inventory_count_reconciliations_tenant_isolation" ON "inventory_count_reconciliations"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "employee_schedules" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "employee_schedules" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "employee_schedules_tenant_isolation" ON "employee_schedules";
--> statement-breakpoint
CREATE POLICY "employee_schedules_tenant_isolation" ON "employee_schedules"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "tenant_report_settings" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "tenant_report_settings" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_report_settings_tenant_isolation" ON "tenant_report_settings";
--> statement-breakpoint
CREATE POLICY "tenant_report_settings_tenant_isolation" ON "tenant_report_settings"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "tenant_notification_overrides" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "tenant_notification_overrides" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_notification_overrides_tenant_isolation" ON "tenant_notification_overrides";
--> statement-breakpoint
CREATE POLICY "tenant_notification_overrides_tenant_isolation" ON "tenant_notification_overrides"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "billing_reminders_sent" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "billing_reminders_sent" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "billing_reminders_sent_tenant_isolation" ON "billing_reminders_sent";
--> statement-breakpoint
CREATE POLICY "billing_reminders_sent_tenant_isolation" ON "billing_reminders_sent"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "tenant_deletions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "tenant_deletions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_deletions_tenant_isolation" ON "tenant_deletions";
--> statement-breakpoint
CREATE POLICY "tenant_deletions_tenant_isolation" ON "tenant_deletions"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "billing_pay_links" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "billing_pay_links" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "billing_pay_links_tenant_isolation" ON "billing_pay_links";
--> statement-breakpoint
CREATE POLICY "billing_pay_links_tenant_isolation" ON "billing_pay_links"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "collection_ingest_devices" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "collection_ingest_devices" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "collection_ingest_devices_tenant_isolation" ON "collection_ingest_devices";
--> statement-breakpoint
CREATE POLICY "collection_ingest_devices_tenant_isolation" ON "collection_ingest_devices"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS "billing_pay_links_token_lookup" ON "billing_pay_links";
--> statement-breakpoint
CREATE POLICY "billing_pay_links_token_lookup" ON "billing_pay_links"
  FOR SELECT
  USING ("token_hash" = NULLIF(current_setting('app.token_hash', true), ''));
--> statement-breakpoint
DROP POLICY IF EXISTS "collection_ingest_devices_token_lookup" ON "collection_ingest_devices";
--> statement-breakpoint
CREATE POLICY "collection_ingest_devices_token_lookup" ON "collection_ingest_devices"
  FOR SELECT
  USING ("token_hash" = NULLIF(current_setting('app.token_hash', true), ''));
--> statement-breakpoint
ALTER TABLE "tenants" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "tenants" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "tenants_tenant_context" ON "tenants";
--> statement-breakpoint
CREATE POLICY "tenants_tenant_context" ON "tenants"
  FOR ALL
  USING (NULLIF(current_setting('app.tenant_id', true), '') IS NULL OR "id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (NULLIF(current_setting('app.tenant_id', true), '') IS NULL OR "id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "tenant_members" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "tenant_members" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "tenant_members_tenant_context" ON "tenant_members";
--> statement-breakpoint
CREATE POLICY "tenant_members_tenant_context" ON "tenant_members"
  FOR ALL
  USING (NULLIF(current_setting('app.tenant_id', true), '') IS NULL OR "tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (NULLIF(current_setting('app.tenant_id', true), '') IS NULL OR "tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "auth_devices" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "auth_devices" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "auth_devices_tenant_context" ON "auth_devices";
--> statement-breakpoint
CREATE POLICY "auth_devices_tenant_context" ON "auth_devices"
  FOR ALL
  USING (NULLIF(current_setting('app.tenant_id', true), '') IS NULL OR "tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (NULLIF(current_setting('app.tenant_id', true), '') IS NULL OR "tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "web_live_sessions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "web_live_sessions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "web_live_sessions_tenant_isolation" ON "web_live_sessions";
--> statement-breakpoint
CREATE POLICY "web_live_sessions_tenant_isolation" ON "web_live_sessions"
  FOR ALL
  USING (
    "tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid
    OR "user_id" IN (SELECT m."user_id" FROM "tenant_members" m WHERE m."tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  )
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS "ai_knowledge_documents_tenant_isolation" ON "ai_knowledge_documents";
--> statement-breakpoint
CREATE POLICY "ai_knowledge_documents_tenant_isolation" ON "ai_knowledge_documents"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS "ai_knowledge_chunks_tenant_isolation" ON "ai_knowledge_chunks";
--> statement-breakpoint
CREATE POLICY "ai_knowledge_chunks_tenant_isolation" ON "ai_knowledge_chunks"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS "ai_operation_groups_tenant_isolation" ON "ai_operation_groups";
--> statement-breakpoint
CREATE POLICY "ai_operation_groups_tenant_isolation" ON "ai_operation_groups"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS "ai_operations_tenant_isolation" ON "ai_operations";
--> statement-breakpoint
CREATE POLICY "ai_operations_tenant_isolation" ON "ai_operations"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS "ai_import_sessions_tenant_isolation" ON "ai_import_sessions";
--> statement-breakpoint
CREATE POLICY "ai_import_sessions_tenant_isolation" ON "ai_import_sessions"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS "ai_import_rows_tenant_isolation" ON "ai_import_rows";
--> statement-breakpoint
CREATE POLICY "ai_import_rows_tenant_isolation" ON "ai_import_rows"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS "money_movements_tenant_isolation" ON "money_movements";
--> statement-breakpoint
CREATE POLICY "money_movements_tenant_isolation" ON "money_movements"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS "financial_categories_tenant_isolation" ON "financial_categories";
--> statement-breakpoint
DROP POLICY IF EXISTS "financial_categories_read" ON "financial_categories";
--> statement-breakpoint
DROP POLICY IF EXISTS "financial_categories_write" ON "financial_categories";
--> statement-breakpoint
CREATE POLICY "financial_categories_read" ON "financial_categories"
  FOR SELECT
  USING ("tenant_id" IS NULL OR "tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS "financial_categories_insert" ON "financial_categories";
--> statement-breakpoint
CREATE POLICY "financial_categories_insert" ON "financial_categories"
  FOR INSERT
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS "financial_categories_update" ON "financial_categories";
--> statement-breakpoint
CREATE POLICY "financial_categories_update" ON "financial_categories"
  FOR UPDATE
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS "financial_categories_delete" ON "financial_categories";
--> statement-breakpoint
CREATE POLICY "financial_categories_delete" ON "financial_categories"
  FOR DELETE
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
ALTER TABLE "notification_preferences" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "notification_digest_queue" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "push_tokens" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "push_receipts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "stock_discrepancies" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "financial_categories" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "money_movements" FORCE ROW LEVEL SECURITY;
