import { and, eq, sql } from "drizzle-orm";

import { withTenant } from "@/lib/db";
import { aiUsageMonthly } from "@/lib/db/schema";
import type { AgentUsage } from "@/lib/ai/responses";

/**
 * AI assistant usage per store per UTC month (table `ai_usage_monthly`).
 *
 * Two jobs:
 *  - fair use: `aiQuotaStatus()` tells the chat route whether the store still
 *    has AI questions left this month (AI_MONTHLY_QUESTION_LIMIT, default 300,
 *    0 = unlimited). Answers themselves are never altered.
 *  - cost: every answered question adds its provider token counts, so /admin
 *    can show what each store actually costs.
 */

export const DEFAULT_MONTHLY_QUESTION_LIMIT = 300;

/** The configured monthly limit; 0 or a bad value means "no limit". */
export function monthlyQuestionLimit(): number {
  const raw = process.env.AI_MONTHLY_QUESTION_LIMIT;
  if (raw === undefined || raw.trim() === "") return DEFAULT_MONTHLY_QUESTION_LIMIT;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** First day of the current UTC month as YYYY-MM-DD. */
export function currentMonth(now = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

export interface AiQuotaStatus {
  used: number;
  /** 0 = unlimited. */
  limit: number;
  exhausted: boolean;
}

export async function aiQuotaStatus(tenantId: string): Promise<AiQuotaStatus> {
  const limit = monthlyQuestionLimit();
  const month = currentMonth();
  const [row] = await withTenant(tenantId, (tx) =>
    tx
      .select({ questions: aiUsageMonthly.questions })
      .from(aiUsageMonthly)
      .where(and(eq(aiUsageMonthly.tenantId, tenantId), eq(aiUsageMonthly.month, month)))
      .limit(1),
  );
  const used = row?.questions ?? 0;
  return { used, limit, exhausted: limit > 0 && used >= limit };
}

/**
 * Add one answered question to this month's row. A turn the model never saw
 * (trivial greeting fast path → zero tokens) is not counted. Never throws:
 * usage accounting must not break an answer the user already has.
 */
export async function recordAiUsage(tenantId: string, usage: AgentUsage): Promise<void> {
  if (!usage || usage.promptTokens <= 0) return;
  const month = currentMonth();
  try {
    await withTenant(tenantId, (tx) =>
      tx
        .insert(aiUsageMonthly)
        .values({
          tenantId,
          month,
          questions: 1,
          promptTokens: usage.promptTokens,
          cachedTokens: usage.cachedTokens ?? 0,
          completionTokens: usage.completionTokens,
          thinkingTokens: usage.thinkingTokens ?? 0,
        })
        .onConflictDoUpdate({
          target: [aiUsageMonthly.tenantId, aiUsageMonthly.month],
          set: {
            questions: sql`${aiUsageMonthly.questions} + 1`,
            promptTokens: sql`${aiUsageMonthly.promptTokens} + ${usage.promptTokens}`,
            cachedTokens: sql`${aiUsageMonthly.cachedTokens} + ${usage.cachedTokens ?? 0}`,
            completionTokens: sql`${aiUsageMonthly.completionTokens} + ${usage.completionTokens}`,
            thinkingTokens: sql`${aiUsageMonthly.thinkingTokens} + ${usage.thinkingTokens ?? 0}`,
            updatedAt: sql`now()`,
          },
        }),
    );
  } catch (err) {
    console.warn("[ai/usage] record failed (non-fatal):", err instanceof Error ? err.message : err);
  }
}
