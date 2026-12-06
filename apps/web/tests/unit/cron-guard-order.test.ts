/**
 * SEC-03 (cron lock-out) — the cron secret is checked BEFORE the per-IP rate
 * limit, so unauthenticated calls (e.g. SSRF self-requests sharing the real
 * cron container's "unknown" IP bucket) never consume capacity.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const rl = vi.hoisted(() => ({ fn: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/ratelimit", () => ({ rateLimit: rl.fn }));
vi.mock("@/lib/it/telemetry", () => ({ recordCronRun: vi.fn(async () => undefined) }));
vi.mock("@/lib/demo/clone-tenant", () => ({ cleanupIdleDemoClones: vi.fn(async () => 0) }));

import { checkCronSecret, guardCronRequest } from "@/lib/cron/auth";
import { POST as demoCleanup } from "@/app/api/cron/demo-cleanup/route";

const SECRET = "cron-test-secret-0123456789";
const req = (auth?: string) =>
  new NextRequest("http://localhost/api/cron/x", {
    method: "POST",
    headers: auth ? { authorization: auth } : {},
  });

beforeEach(() => {
  process.env.CRON_SECRET = SECRET;
  rl.fn.mockClear();
  rl.fn.mockResolvedValue({ ok: true });
});

describe("guardCronRequest ordering", () => {
  it.each([undefined, "Bearer wrong", `Bearer ${SECRET}x`, "Basic abc"])(
    "rejects %j with 401 without touching the rate-limit bucket",
    async (auth) => {
      const res = await guardCronRequest(req(auth), { bucket: "cron.test" });
      expect(res?.status).toBe(401);
      expect(rl.fn).not.toHaveBeenCalled();
    },
  );

  it("counts and admits a correct secret", async () => {
    const res = await guardCronRequest(req(`Bearer ${SECRET}`), { bucket: "cron.test" });
    expect(res).toBeNull();
    expect(rl.fn).toHaveBeenCalledTimes(1);
  });

  it("still rate-limits a correct secret once the bucket is exhausted", async () => {
    rl.fn.mockResolvedValue({ ok: false });
    const res = await guardCronRequest(req(`Bearer ${SECRET}`), { bucket: "cron.test" });
    expect(res?.status).toBe(429);
  });

  it("fails closed without CRON_SECRET", () => {
    delete process.env.CRON_SECRET;
    expect(checkCronSecret("anything")).toBe(false);
    expect(checkCronSecret("")).toBe(false);
  });

  it("a formerly-inline route (demo-cleanup) uses the same ordering", async () => {
    for (let i = 0; i < 10; i++) expect((await demoCleanup(req("Bearer nope"))).status).toBe(401);
    expect(rl.fn).not.toHaveBeenCalled();
    expect((await demoCleanup(req(`Bearer ${SECRET}`))).status).toBe(200);
    expect(rl.fn).toHaveBeenCalledTimes(1);
  });
});
