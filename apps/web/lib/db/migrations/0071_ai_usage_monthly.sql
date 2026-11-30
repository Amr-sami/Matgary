-- AI assistant usage per store per calendar month (UTC).
--
-- One row per (tenant, month), incremented after every answered AI question.
-- Feeds two things:
--   • the monthly fair-use limit on AI questions (AI_MONTHLY_QUESTION_LIMIT),
--   • the per-store AI cost view in /admin (tokens × provider price).
--
-- Token columns mirror what the provider reports: prompt_tokens includes
-- cached_tokens (billed at a fraction of the input price); thinking_tokens
-- are hidden reasoning tokens billed as output.

CREATE TABLE IF NOT EXISTS "ai_usage_monthly" (
    "tenant_id" uuid NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
    "month" date NOT NULL,
    "questions" integer NOT NULL DEFAULT 0,
    "prompt_tokens" bigint NOT NULL DEFAULT 0,
    "cached_tokens" bigint NOT NULL DEFAULT 0,
    "completion_tokens" bigint NOT NULL DEFAULT 0,
    "thinking_tokens" bigint NOT NULL DEFAULT 0,
    "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
    PRIMARY KEY ("tenant_id", "month")
);
--> statement-breakpoint
ALTER TABLE "ai_usage_monthly" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "ai_usage_monthly" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DROP POLICY IF EXISTS "ai_usage_monthly_tenant_isolation" ON "ai_usage_monthly";
--> statement-breakpoint
CREATE POLICY "ai_usage_monthly_tenant_isolation" ON "ai_usage_monthly"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
