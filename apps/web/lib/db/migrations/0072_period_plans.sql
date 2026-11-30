-- One product, six billing periods (docs: reports/Storo subscription pricing model.md).
--
-- Every plan has every feature; they differ only in how long one payment
-- covers. platform_plans gains:
--   period_months  — months one payment covers; 0 = lifetime (never renews)
--   price_egp      — total charged for the period, EGP incl. VAT
--   list_price_egp — honest struck-through price (845 × months; 1,200 for
--                    the monthly launch price); NULL = none shown
--   badge          — 'popular' | 'best' | 'founder' | NULL
-- monthly_egp stays as the per-month equivalent for older readers.
--
-- The old single 'professional' plan (EGP 299/month) stops being sold but
-- remains so existing subscription rows still resolve.

ALTER TABLE "platform_plans"
    ADD COLUMN IF NOT EXISTS "period_months" integer NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS "price_egp" integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "list_price_egp" integer,
    ADD COLUMN IF NOT EXISTS "badge" text;
--> statement-breakpoint
UPDATE "platform_plans" SET "purchasable" = false WHERE "key" = 'professional';
--> statement-breakpoint
INSERT INTO "platform_plans" (
    "key", "label_ar", "label_en", "tagline_ar", "tagline_en",
    "monthly_egp", "purchasable", "features_ar", "features_en", "sort_order",
    "period_months", "price_egp", "list_price_egp", "badge"
) VALUES
    ('m1', 'شهر', '1 month', 'سعر الإطلاق', 'Launch price',
     845, true,
     ARRAY['كل المميزات: نقطة بيع، مخزون، فواتير، تقارير','منتجات وموظفين بدون حد','المساعد الذكي','كل التحديثات والمميزات الجاية مجانًا'],
     ARRAY['Every feature: POS, stock, invoices, reports','Unlimited products and staff','The AI assistant','Every future update and feature included'],
     100, 1, 845, 1200, NULL),
    ('m3', '3 شهور', '3 months', 'جرّب براحتك', 'Try it at your pace',
     800, true,
     ARRAY['كل المميزات: نقطة بيع، مخزون، فواتير، تقارير','منتجات وموظفين بدون حد','المساعد الذكي','كل التحديثات والمميزات الجاية مجانًا'],
     ARRAY['Every feature: POS, stock, invoices, reports','Unlimited products and staff','The AI assistant','Every future update and feature included'],
     110, 3, 2399, 2535, NULL),
    ('m6', '6 شهور', '6 months', 'نص سنة', 'Half a year',
     750, true,
     ARRAY['كل المميزات: نقطة بيع، مخزون، فواتير، تقارير','منتجات وموظفين بدون حد','المساعد الذكي','كل التحديثات والمميزات الجاية مجانًا'],
     ARRAY['Every feature: POS, stock, invoices, reports','Unlimited products and staff','The AI assistant','Every future update and feature included'],
     120, 6, 4499, 5070, NULL),
    ('m12', 'سنة', '1 year', 'شهرين مجانًا', '2 months free',
     704, true,
     ARRAY['كل المميزات: نقطة بيع، مخزون، فواتير، تقارير','منتجات وموظفين بدون حد','المساعد الذكي','كل التحديثات والمميزات الجاية مجانًا'],
     ARRAY['Every feature: POS, stock, invoices, reports','Unlimited products and staff','The AI assistant','Every future update and feature included'],
     130, 12, 8450, 10140, 'popular'),
    ('m24', 'سنتين', '2 years', '6 شهور مجانًا', '6 months free',
     625, true,
     ARRAY['كل المميزات: نقطة بيع، مخزون، فواتير، تقارير','منتجات وموظفين بدون حد','المساعد الذكي','كل التحديثات والمميزات الجاية مجانًا'],
     ARRAY['Every feature: POS, stock, invoices, reports','Unlimited products and staff','The AI assistant','Every future update and feature included'],
     140, 24, 14999, 20280, 'best'),
    ('lifetime', 'مدى الحياة', 'Lifetime', 'ادفع مرة واحدة — للمؤسسين فقط', 'Pay once — founders only',
     34999, true,
     ARRAY['كل المميزات: نقطة بيع، مخزون، فواتير، تقارير','منتجات وموظفين بدون حد','المساعد الذكي','كل التحديثات والمميزات الجاية مجانًا'],
     ARRAY['Every feature: POS, stock, invoices, reports','Unlimited products and staff','The AI assistant','Every future update and feature included'],
     150, 0, 34999, NULL, 'founder')
ON CONFLICT ("key") DO UPDATE SET
    "period_months" = EXCLUDED."period_months",
    "price_egp" = EXCLUDED."price_egp",
    "list_price_egp" = EXCLUDED."list_price_egp",
    "badge" = EXCLUDED."badge",
    "monthly_egp" = EXCLUDED."monthly_egp",
    "purchasable" = EXCLUDED."purchasable",
    "updated_at" = now();
