// Admin: AI assistant usage and estimated provider cost per store.
//
// Reads ai_usage_monthly (migration 0071) through the admin connection.
// Cost is an ESTIMATE: tokens × per-million prices from env, defaulting to
// Gemini Flash-class list prices. Set AI_PRICE_INPUT_PER_M /
// AI_PRICE_CACHED_PER_M / AI_PRICE_OUTPUT_PER_M (USD) to the billed rates.

import { sql } from "drizzle-orm";
import { getAdminDb } from "./db";
import { currentMonth, monthlyQuestionLimit } from "@/lib/repo/ai-usage";

export interface AiUsageMonth {
  month: string; // YYYY-MM-01
  questions: number;
  promptTokens: number;
  cachedTokens: number;
  outputTokens: number; // completion + thinking
  estCostUsd: number;
}

export interface TenantAiUsage {
  limit: number; // 0 = unlimited
  currentMonth: string;
  months: AiUsageMonth[]; // newest first, up to 6
}

function price(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 && process.env[name] !== undefined && process.env[name] !== "" ? n : fallback;
}

export function aiPrices() {
  return {
    input: price("AI_PRICE_INPUT_PER_M", 0.75),
    cached: price("AI_PRICE_CACHED_PER_M", 0.075),
    output: price("AI_PRICE_OUTPUT_PER_M", 3.75),
  };
}

export function estimateCostUsd(r: { promptTokens: number; cachedTokens: number; outputTokens: number }): number {
  const p = aiPrices();
  const fresh = Math.max(0, r.promptTokens - r.cachedTokens);
  return (fresh * p.input + r.cachedTokens * p.cached + r.outputTokens * p.output) / 1_000_000;
}

export async function getTenantAiUsage(tenantId: string): Promise<TenantAiUsage> {
  const db = getAdminDb();
  type Row = {
    month: string;
    questions: number | string;
    prompt_tokens: number | string;
    cached_tokens: number | string;
    completion_tokens: number | string;
    thinking_tokens: number | string;
  };
  const rows = (await db.execute(sql`
    SELECT to_char(month, 'YYYY-MM-DD') AS month, questions, prompt_tokens,
           cached_tokens, completion_tokens, thinking_tokens
      FROM ai_usage_monthly
     WHERE tenant_id = ${tenantId}::uuid
     ORDER BY month DESC
     LIMIT 6
  `)) as unknown;
  const list = Array.isArray(rows) ? (rows as Row[]) : ((rows as { rows?: Row[] }).rows ?? []);
  return {
    limit: monthlyQuestionLimit(),
    currentMonth: currentMonth(),
    months: list.map((r) => {
      const m = {
        month: r.month,
        questions: Number(r.questions),
        promptTokens: Number(r.prompt_tokens),
        cachedTokens: Number(r.cached_tokens),
        outputTokens: Number(r.completion_tokens) + Number(r.thinking_tokens),
      };
      return { ...m, estCostUsd: estimateCostUsd(m) };
    }),
  };
}
