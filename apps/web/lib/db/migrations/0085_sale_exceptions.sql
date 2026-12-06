-- Audit SEC-06: append-only trail of sale exceptions (price override,
-- backdate, oversell). One row per exception a sale / sale edit used, written
-- inside the same transaction as the sale. Tenant-scoped by RLS; the app role
-- may only INSERT and SELECT, and a trigger refuses UPDATE always and DELETE
-- unless the owning tenant row is already gone (the ON DELETE CASCADE of a
-- tenant purge). TRUNCATE is left to privileges: no app role holds it (only
-- the migration superuser, e.g. the test-DB wipe's TRUNCATE tenants CASCADE). No FK to sales / users / branches on purpose: voiding a sale
-- or removing a user must not erase its audit trail.
CREATE TABLE IF NOT EXISTS "sale_exceptions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "branch_id" uuid,
  "actor_user_id" uuid,
  "kind" text NOT NULL CHECK ("kind" IN ('price_override', 'backdate', 'oversell')),
  "source" text NOT NULL CHECK ("source" IN ('cart', 'legacy_sale', 'sale_edit')),
  "invoice_id" text,
  "sale_id" uuid,
  "product_id" uuid,
  "original_value" text NOT NULL,
  "overridden_value" text NOT NULL,
  "reason" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sale_exceptions_tenant_created_idx"
  ON "sale_exceptions" ("tenant_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sale_exceptions_tenant_invoice_idx"
  ON "sale_exceptions" ("tenant_id", "invoice_id");
--> statement-breakpoint
ALTER TABLE "sale_exceptions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "sale_exceptions" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "sale_exceptions_tenant_select" ON "sale_exceptions";
--> statement-breakpoint
CREATE POLICY "sale_exceptions_tenant_select" ON "sale_exceptions" FOR SELECT
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS "sale_exceptions_tenant_insert" ON "sale_exceptions";
--> statement-breakpoint
CREATE POLICY "sale_exceptions_tenant_insert" ON "sale_exceptions" FOR INSERT
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION "sale_exceptions_append_only"() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM tenants WHERE id = OLD.tenant_id) THEN
      RETURN OLD; -- tenant purge cascade
    END IF;
  END IF;
  RAISE EXCEPTION 'sale_exceptions is append-only (%)', TG_OP USING ERRCODE = '42501';
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS "sale_exceptions_append_only_trg" ON "sale_exceptions";
--> statement-breakpoint
CREATE TRIGGER "sale_exceptions_append_only_trg"
  BEFORE UPDATE OR DELETE ON "sale_exceptions"
  FOR EACH ROW EXECUTE FUNCTION "sale_exceptions_append_only"();
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'matgary_app') THEN
    GRANT SELECT, INSERT ON "sale_exceptions" TO matgary_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON "sale_exceptions" FROM matgary_app;
  END IF;
END $$;
