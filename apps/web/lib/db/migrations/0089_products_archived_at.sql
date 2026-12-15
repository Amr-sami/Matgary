-- 0089 — "Delete product" for products that already have sales.
--
-- sales.product_id is ON DELETE RESTRICT, so a product with sales cannot be
-- removed. Deleting such a product now sets archived_at instead: sales keep
-- their row, and every catalogue list, count and stock alert filters it out.
ALTER TABLE products ADD COLUMN IF NOT EXISTS archived_at timestamptz;
