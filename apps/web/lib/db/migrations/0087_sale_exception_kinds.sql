-- Second security review M-1 / M-2: two new audited sale-exception kinds and
-- an append-only list-price trail (product_price_changes, at the end).
--   discount               — a discount given by anyone but the owner (allowed,
--                            never capped; recorded with before/after amount and
--                            the effective percentage).
--   price_change_near_sale — a user without override_price changed a product's
--                            list price shortly after selling that product.
-- plus the `price_change` source, and two nullable columns: `percent` (the
-- discount percentage, queryable for a future owner threshold) and `detail`
-- (structured extras: discount type/value, scope, previous values).
--
-- Safe on a populated DB: ADD COLUMN without a default is metadata-only; the
-- CHECKs are re-added NOT VALID (brief ACCESS EXCLUSIVE, no scan) and then
-- validated under SHARE UPDATE EXCLUSIVE, which does not block reads or
-- inserts. Every existing row already satisfies the wider CHECKs. Append-only
-- trigger, RLS policies and grants from 0085 are untouched.
ALTER TABLE "sale_exceptions" ADD COLUMN IF NOT EXISTS "percent" numeric(6,2);
--> statement-breakpoint
ALTER TABLE "sale_exceptions" ADD COLUMN IF NOT EXISTS "detail" jsonb;
--> statement-breakpoint
ALTER TABLE "sale_exceptions" DROP CONSTRAINT IF EXISTS "sale_exceptions_kind_check";
--> statement-breakpoint
ALTER TABLE "sale_exceptions" ADD CONSTRAINT "sale_exceptions_kind_check"
  CHECK ("kind" IN ('price_override', 'backdate', 'oversell', 'discount', 'price_change_near_sale')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "sale_exceptions" VALIDATE CONSTRAINT "sale_exceptions_kind_check";
--> statement-breakpoint
ALTER TABLE "sale_exceptions" DROP CONSTRAINT IF EXISTS "sale_exceptions_source_check";
--> statement-breakpoint
ALTER TABLE "sale_exceptions" ADD CONSTRAINT "sale_exceptions_source_check"
  CHECK ("source" IN ('cart', 'legacy_sale', 'sale_edit', 'price_change')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "sale_exceptions" VALIDATE CONSTRAINT "sale_exceptions_source_check";
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sale_exceptions_tenant_kind_created_idx"
  ON "sale_exceptions" ("tenant_id", "kind", "created_at");
--> statement-breakpoint
-- M-2: append-only trail of list-price changes (who, old, new, which path).
-- Cost is deliberately NOT stored here (view_cost-only data stays in the
-- activity log, which is redacted per viewer). Same isolation model as
-- sale_exceptions: FORCE RLS, SELECT/INSERT only, UPDATE/DELETE refused by
-- trigger except the tenant-purge cascade. No FK to products/users so
-- deleting either keeps the trail.
CREATE TABLE IF NOT EXISTS "product_price_changes" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "product_id" uuid NOT NULL,
  "actor_user_id" uuid,
  "source" text NOT NULL,
  "old_price" numeric(12,2) NOT NULL,
  "new_price" numeric(12,2) NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "product_price_changes_tenant_product_created_idx"
  ON "product_price_changes" ("tenant_id", "product_id", "created_at");
--> statement-breakpoint
ALTER TABLE "product_price_changes" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "product_price_changes" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "product_price_changes_tenant_select" ON "product_price_changes";
--> statement-breakpoint
CREATE POLICY "product_price_changes_tenant_select" ON "product_price_changes" FOR SELECT
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DROP POLICY IF EXISTS "product_price_changes_tenant_insert" ON "product_price_changes";
--> statement-breakpoint
CREATE POLICY "product_price_changes_tenant_insert" ON "product_price_changes" FOR INSERT
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
--> statement-breakpoint
DROP TRIGGER IF EXISTS "product_price_changes_append_only_trg" ON "product_price_changes";
--> statement-breakpoint
CREATE TRIGGER "product_price_changes_append_only_trg"
  BEFORE UPDATE OR DELETE ON "product_price_changes"
  FOR EACH ROW EXECUTE FUNCTION "sale_exceptions_append_only"();
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'matgary_app') THEN
    GRANT SELECT, INSERT ON "product_price_changes" TO matgary_app;
    REVOKE UPDATE, DELETE, TRUNCATE ON "product_price_changes" FROM matgary_app;
  END IF;
END $$;
