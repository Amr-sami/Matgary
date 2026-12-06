/**
 * L-A4 — the notification SSE stream re-checks the session on every
 * heartbeat and closes once it would no longer be accepted (token_version
 * bump, membership gone / moved, suspension, bearer revocation marker), so
 * a revoked session no longer keeps its stream for up to 5 minutes.
 * Everything around the route is mocked; no DB.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const S = vi.hoisted(() => ({
  ctx: {
    tenantId: "t1" as string | null,
    tokenVersion: 3,
    tenantSuspendedAt: null as Date | null,
  },
  revoked: false,
  throwCtx: false,
  ctxCalls: 0,
  deviceId: null as string | null,
}));

vi.mock("@/lib/auth", () => ({
  resolveTenantContext: async () => {
    S.ctxCalls++;
    if (S.throwCtx) throw new Error("db down");
    return { ...S.ctx };
  },
}));
vi.mock("@/lib/api/auth-helpers", () => ({
  isRevoked: async () => S.revoked,
  requireTenant: async () => ({
    ok: true,
    ctx: { userId: "u1", tenantId: "t1", role: "owner", permissions: [], deviceId: S.deviceId },
  }),
}));
vi.mock("@/lib/repo/notifications", () => ({
  listNotificationsForUser: async () => [],
  unreadNotificationCount: async () => 0,
}));
vi.mock("@/lib/notifications/events", () => ({
  formatSaleAlertSse: () => "",
  parseSaleAlertMessage: () => null,
  subscribeUserNotificationEvents: async () => ({ unsubscribe: async () => {} }),
}));

const { streamSessionStillValid } = await import("@/lib/auth-stream-liveness");
const route = await import("@/app/api/notifications/stream/route");

const base = { userId: "u1", tenantId: "t1", tokenVersion: 3, deviceId: null, openedAtSec: 1 };

beforeEach(() => {
  S.ctx = { tenantId: "t1", tokenVersion: 3, tenantSuspendedAt: null };
  S.revoked = false;
  S.throwCtx = false;
  S.ctxCalls = 0;
  S.deviceId = null;
});

describe("streamSessionStillValid", () => {
  it("valid while nothing changed", async () => {
    expect(await streamSessionStillValid(base)).toBe(true);
  });
  it("token_version bump → invalid", async () => {
    S.ctx.tokenVersion = 4;
    expect(await streamSessionStillValid(base)).toBe(false);
  });
  it("membership removed / moved → invalid", async () => {
    S.ctx.tenantId = null;
    expect(await streamSessionStillValid(base)).toBe(false);
    S.ctx.tenantId = "t2";
    expect(await streamSessionStillValid(base)).toBe(false);
  });
  it("tenant suspended → invalid", async () => {
    S.ctx.tenantSuspendedAt = new Date();
    expect(await streamSessionStillValid(base)).toBe(false);
  });
  it("bearer device revoked → invalid; cookie sessions skip the device check", async () => {
    S.revoked = true;
    expect(await streamSessionStillValid({ ...base, deviceId: "d1" })).toBe(false);
    expect(await streamSessionStillValid(base)).toBe(true);
  });
  it("fails closed on an error", async () => {
    S.throwCtx = true;
    expect(await streamSessionStillValid(base)).toBe(false);
  });
});

describe("GET /api/notifications/stream", () => {
  async function open() {
    const ac = new AbortController();
    const res = await route.GET({ signal: ac.signal } as never);
    const reader = res.body!.getReader();
    // initial snapshot + "connected"
    await reader.read();
    await reader.read();
    return { reader, ac };
  }

  it("keeps pinging while the session is valid, closes on the first heartbeat after revocation", async () => {
    vi.useFakeTimers();
    try {
      const { reader } = await open();
      await vi.advanceTimersByTimeAsync(25_000);
      const ping = await reader.read();
      expect(new TextDecoder().decode(ping.value)).toContain("ping");

      S.ctx.tokenVersion = 4; // sign out everywhere / password change
      await vi.advanceTimersByTimeAsync(25_000);
      const end = await reader.read();
      expect(end.done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes on suspension", async () => {
    vi.useFakeTimers();
    try {
      const { reader } = await open();
      S.ctx.tenantSuspendedAt = new Date();
      await vi.advanceTimersByTimeAsync(25_000);
      expect((await reader.read()).done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads the (cached) context once per heartbeat, not per event", async () => {
    vi.useFakeTimers();
    try {
      const { reader, ac } = await open();
      const before = S.ctxCalls;
      await vi.advanceTimersByTimeAsync(25_000 * 3);
      expect(S.ctxCalls - before).toBe(3);
      ac.abort();
      void reader;
    } finally {
      vi.useRealTimers();
    }
  });
});
