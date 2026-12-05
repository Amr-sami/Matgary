-- IT operations dashboard (/admin/it).
--
-- 1. A third platform-admin role, it_admin: sees the IT dashboard (health,
--    latency, errors, integrations, renewals, app/users) and nothing that
--    touches tenants, plans, broadcasts or other admins. Added by a
--    super_admin from /admin/admins like any other admin.
-- 2. it_renewals: manual tracker for things that expire and must be renewed
--    by hand (Apple Developer, Google Play, domain, VPS, Cloudflare, API
--    plans). The dashboard counts down to renews_on. Admin-only table — no
--    tenant_id, outside RLS, read through the matgary_admin connection.

ALTER TABLE "admins" DROP CONSTRAINT IF EXISTS "admins_role_check";
--> statement-breakpoint
ALTER TABLE "admins" ADD CONSTRAINT "admins_role_check"
  CHECK ("role" IN ('super_admin', 'ops_admin', 'it_admin'));
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "it_renewals" (
  "id"                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "name"                text NOT NULL,
  "category"            text NOT NULL DEFAULT 'other',
  "renews_on"           date NOT NULL,
  "cost"                text,
  "notes"               text,
  "created_by_admin_id" uuid REFERENCES "admins"("id") ON DELETE SET NULL,
  "created_at"          timestamptz NOT NULL DEFAULT now(),
  "updated_at"          timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "it_renewals_renews_on_idx" ON "it_renewals" ("renews_on");
--> statement-breakpoint
REVOKE ALL ON "it_renewals" FROM PUBLIC;
