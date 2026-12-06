-- SEC-01 — wa_webhook_events: no tenant may read the quarantine.
--
-- 0021 left this table without RLS ("reads go through the admin endpoint")
-- and the tenant API then listed every NULL-tenant row to any owner:
-- unrouted inbound messages of other stores and every event of a deleted
-- store. The code fix moves quarantine reads to /api/admin/*; this makes the
-- database refuse it too.
--
-- 1. FORCE RLS with the standard tenant policy. A NULL-tenant row never
--    matches (NULL = x is not true), so under matgary_app it is invisible
--    and cannot be written. The webhook ingest / processing pipeline and the
--    platform-admin routes use the BYPASSRLS admin pool
--    (lib/whatsapp/system-db.ts); tenant reads run under withTenant.
--
-- 2. tenant_id ON DELETE SET NULL → ON DELETE CASCADE. SET NULL turned a
--    deleted store's events (customer phones, message text) into anonymous
--    quarantine rows kept forever. Deleting a store already hard-deletes
--    every other tenant table by cascade (lib/repo/tenant-deletion.ts),
--    including wa_messages and wa_contacts; its webhook events now follow.
--    Rows ALREADY orphaned by earlier deletions are not deleted here (they
--    cannot be told apart from genuinely unrouted events with certainty);
--    with RLS they are reachable only by platform admins.
--    branch_id / connection_id stay SET NULL: the row keeps its tenant.

ALTER TABLE "wa_webhook_events" DROP CONSTRAINT IF EXISTS "wa_webhook_events_tenant_id_fkey";
--> statement-breakpoint
ALTER TABLE "wa_webhook_events"
  ADD CONSTRAINT "wa_webhook_events_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "wa_webhook_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "wa_webhook_events" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "wa_webhook_events_tenant_isolation" ON "wa_webhook_events";
--> statement-breakpoint
CREATE POLICY "wa_webhook_events_tenant_isolation" ON "wa_webhook_events"
  FOR ALL
  USING ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK ("tenant_id" = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
