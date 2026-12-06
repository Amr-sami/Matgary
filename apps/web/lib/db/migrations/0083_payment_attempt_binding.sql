-- SEC-16 / SEC-17 — bind provider callbacks to our own order record, and make
-- a provider transaction id settle at most once.
--
-- 1. payment_attempts gains the authoritative fields settlement now reads
--    instead of trusting callback data: plan_key (what this checkout buys),
--    provider, currency. Amount was already stored (amount_egp). Legacy rows
--    keep plan_key NULL and can no longer be settled — no provider is live,
--    and a stale pending row must not be activatable from a callback.
--
-- 2. payment_attempts_paymob_txn_idx was a PLAIN index despite the comment
--    calling it unique (SEC-17). It becomes a partial UNIQUE index. Existing
--    duplicates (possible: the old settleAttempt deduped per tenant only) are
--    handled without deleting anything: for every duplicate group the
--    earliest row keeps the id; later rows have it moved to
--    duplicate_transaction_id and paymob_transaction_id set NULL. A NOTICE
--    reports how many rows were moved.

ALTER TABLE "payment_attempts" ADD COLUMN IF NOT EXISTS "plan_key" text;
--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD COLUMN IF NOT EXISTS "provider" text;
--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD COLUMN IF NOT EXISTS "currency" text NOT NULL DEFAULT 'EGP';
--> statement-breakpoint
ALTER TABLE "payment_attempts" ADD COLUMN IF NOT EXISTS "duplicate_transaction_id" text;
--> statement-breakpoint
DO $$
DECLARE moved integer;
BEGIN
  WITH ranked AS (
    SELECT id,
           row_number() OVER (
             PARTITION BY paymob_transaction_id
             ORDER BY settled_at NULLS LAST, attempted_at, id
           ) AS rn
      FROM payment_attempts
     WHERE paymob_transaction_id IS NOT NULL
  )
  UPDATE payment_attempts p
     SET duplicate_transaction_id = p.paymob_transaction_id,
         paymob_transaction_id = NULL
    FROM ranked r
   WHERE r.id = p.id AND r.rn > 1;
  GET DIAGNOSTICS moved = ROW_COUNT;
  IF moved > 0 THEN
    RAISE NOTICE '0083: moved % duplicate payment transaction id(s) to duplicate_transaction_id', moved;
  END IF;
END $$;
--> statement-breakpoint
DROP INDEX IF EXISTS "payment_attempts_paymob_txn_idx";
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payment_attempts_paymob_txn_idx"
  ON "payment_attempts" ("paymob_transaction_id")
  WHERE "paymob_transaction_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payment_attempts_tenant_order_idx"
  ON "payment_attempts" ("tenant_id", "paymob_order_id");
