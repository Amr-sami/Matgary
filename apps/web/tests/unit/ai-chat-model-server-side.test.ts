/**
 * Audit 2026-12 — the AI model is chosen server-side only. The chat route
 * used to pass the request body's `model` straight to the provider, so any
 * client could pick an arbitrary (and arbitrarily expensive) provider model.
 * The field is still accepted (old clients keep getting 200) but ignored.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const runAgent = vi.fn<(input: Record<string, unknown>) => Promise<unknown>>(async () => ({
  response: { reply: "ok", blocks: [], usage: { promptTokens: 1, completionTokens: 1 } },
}));

vi.mock("@/lib/api/auth-helpers", () => ({
  requirePermission: async () => ({
    ok: true,
    ctx: { tenantId: "t1", userId: "u1", role: "owner", permissions: [], branchId: "b1", branchName: "Main" },
  }),
}));
vi.mock("@/lib/ratelimit", () => ({ rateLimit: async () => ({ ok: true, count: 1, resetAt: Date.now() + 60_000 }) }));
vi.mock("@/lib/repo/ai-usage", () => ({
  aiQuotaStatus: async () => ({ allowed: true, used: 0, limit: 100 }),
  recordAiUsage: async () => {},
}));
vi.mock("@/lib/ai/agent", () => ({ runAgent: (i: Record<string, unknown>) => runAgent(i), isTransientlyBusy: () => false }));
vi.mock("@/lib/ai/providers", () => ({
  getActiveProvider: () => ({ name: "gemini", defaultModel: "server-default-model" }),
  NoProviderKeyError: class extends Error {},
}));

const { POST } = await import("@/app/api/ai/chat/route");

function post(body: unknown) {
  return POST(
    new NextRequest("http://localhost/api/ai/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

describe("POST /api/ai/chat model selection", () => {
  beforeEach(() => runAgent.mockClear());

  it("ignores a client-supplied model and still answers 200", async () => {
    const res = await post({ messages: [{ role: "user", content: "كم مبيعات اليوم؟" }], model: "some-expensive-model" });
    expect(res.status).toBe(200);
    expect(runAgent).toHaveBeenCalledTimes(1);
    expect(runAgent.mock.calls[0]![0].model).toBeUndefined();
  });

  it("uses the server default when no model is sent", async () => {
    const res = await post({ messages: [{ role: "user", content: "hello" }] });
    expect(res.status).toBe(200);
    expect(runAgent.mock.calls[0]![0].model).toBeUndefined();
  });
});
