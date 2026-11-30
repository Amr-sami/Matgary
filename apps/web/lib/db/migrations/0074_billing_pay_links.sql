-- Pay-by-link: a store owner renews from an email link, without signing in
-- (the app itself never sells — App Store / Play rules).
--
-- billing_pay_links — one row per link sent. Only the SHA-256 of the token is
--   stored; the token itself lives only in the email. A link can do exactly
--   one thing: start a checkout for its store's subscription. It stops
--   working when it expires, when a newer link is issued for the store
--   (revoked_at), or once a payment succeeds (used_at).
--
-- billing_reminders_sent — which reminder (before_10/7/3/1, after_1/3/7) went
--   out for which access end date, so the daily job never sends one twice.
--
-- Platform tables: looked up by token / scanned across stores by the
-- reminder job, so no tenant RLS (they hold no store data beyond the id).

CREATE TABLE IF NOT EXISTS "billing_pay_links" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
    "token_hash" text NOT NULL UNIQUE,
    "reason" text NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    "used_at" timestamp with time zone,
    "revoked_at" timestamp with time zone,
    "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "billing_pay_links_tenant_idx" ON "billing_pay_links" ("tenant_id", "created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "billing_reminders_sent" (
    "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
    "kind" text NOT NULL,
    "access_ends_on" date NOT NULL,
    "sent_at" timestamp with time zone NOT NULL DEFAULT now(),
    PRIMARY KEY ("tenant_id", "kind", "access_ends_on")
);
