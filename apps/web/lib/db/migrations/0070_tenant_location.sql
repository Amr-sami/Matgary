-- Where the store is: picked on the last sign-up step ("Where's your store?").
--
-- country — ISO 3166-1 alpha-2, one of the 22 Arab League members
--           (packages/domain/src/geo/arab-countries.ts).
-- region  — the first-level division's stable id from the same file
--           (Egyptian governorate, Saudi region, UAE emirate, ...), stored as
--           an English slug so it never depends on the display language.
--
-- Nullable: stores created before this step have neither.

ALTER TABLE "tenants"
    ADD COLUMN IF NOT EXISTS "country" text,
    ADD COLUMN IF NOT EXISTS "region" text;
