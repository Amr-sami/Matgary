-- Customer suggestions at the till (/api/v1/customers/suggest).
--
-- Customers live on sales rows (customer_name / customer_phone), so a
-- "type a few letters, pick the customer" search is a substring match over
-- sales. Trigram GIN indexes make `ILIKE '%…%'` on the name and `LIKE '%…%'`
-- on the phone an index scan instead of a full read of the sales table.
-- pg_trgm is already installed by 0036.

CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sales_customer_name_trgm_idx"
  ON "sales" USING GIN ("customer_name" gin_trgm_ops)
  WHERE "customer_name" IS NOT NULL AND "customer_phone" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sales_customer_phone_trgm_idx"
  ON "sales" USING GIN ("customer_phone" gin_trgm_ops)
  WHERE "customer_phone" IS NOT NULL;
