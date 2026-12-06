/**
 * Audit 2026-12 — attendance late sweep. It is scheduled every 5 minutes
 * (12 runs/hour) but its cron guard allowed the default 6/hour, so half the
 * runs got HTTP 429 in production. It also had no overlap guard, and its
 * per-employee dedupe is check-then-send.
 *
 * Parts 1–2 run withCronLock (single flight, then lease renewal) against the
 * local Redis (skipped without one). Part 3 checks the route wiring with the
 * guard and lock mocked.
 */
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("withCronLock against Redis", async () => {
  const { redis } = await import("@/lib/redis");
  const { withCronLock } = await import("@/lib/cron/lock");
  const name = `test-${Math.random().toString(36).slice(2, 8)}`;

  it.skipIf(!redis)("two overlapping runs → exactly one executes", async () => {
    let executions = 0;
    const slow = async () => {
      executions += 1;
      await new Promise((r) => setTimeout(r, 150));
      return "done";
    };
    const [a, b] = await Promise.all([withCronLock(name, 10_000, slow), withCronLock(name, 10_000, slow)]);
    expect(executions).toBe(1);
    expect([a.ran, b.ran].sort()).toEqual([false, true]);
  });

  it.skipIf(!redis)("releases after the run, so the next tick runs", async () => {
    const r1 = await withCronLock(name, 10_000, async () => 1);
    const r2 = await withCronLock(name, 10_000, async () => 2);
    expect(r1).toEqual({ ran: true, value: 1 });
    expect(r2).toEqual({ ran: true, value: 2 });
  });

  it.skipIf(!redis)("an older run whose lock expired cannot release a newer run's lock", async () => {
    const expiring = `${name}-expiry`;
    let releaseOld!: () => void;
    const oldRun = withCronLock(expiring, 100, () => new Promise<string>((r) => (releaseOld = () => r("old"))));
    await new Promise((r) => setTimeout(r, 250)); // the old run's 100 ms lock has expired
    let releaseNew!: () => void;
    const newRun = withCronLock(expiring, 10_000, () => new Promise<string>((r) => (releaseNew = () => r("new"))));
    await new Promise((r) => setTimeout(r, 50)); // the new run now holds the lock
    releaseOld();
    expect(await oldRun).toEqual({ ran: true, value: "old" });
    // The old run's release must not have deleted the new run's lock.
    expect((await withCronLock(expiring, 10_000, async () => "third")).ran).toBe(false);
    releaseNew();
    expect(await newRun).toEqual({ ran: true, value: "new" });
    expect((await withCronLock(expiring, 10_000, async () => "after")).ran).toBe(true);
  });

  it.skipIf(!redis)("releases even when the run throws", async () => {
    await expect(withCronLock(name, 10_000, async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect((await withCronLock(name, 10_000, async () => "after")).ran).toBe(true);
  });
});

describe("withCronLock lease renewal against Redis", async () => {
  const { redis } = await import("@/lib/redis");
  const { withCronLock } = await import("@/lib/cron/lock");
  const uniq = () => `lease-${Math.random().toString(36).slice(2, 10)}`;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const isRenew = (args: unknown[]) => typeof args[0] === "string" && (args[0] as string).includes("pexpire");

  it.skipIf(!redis)("renews while running: the lease outlives its TTL and blocks other runs", async () => {
    const name = uniq();
    let heldAtEnd = false;
    const outer = withCronLock(name, 300, async (lease) => {
      await sleep(900); // three TTLs
      heldAtEnd = lease.held();
      return "done";
    }, { renewEveryMs: 100 });
    await sleep(600); // past the original 300 ms TTL
    expect((await withCronLock(name, 300, async () => "intruder")).ran).toBe(false);
    expect(await outer).toEqual({ ran: true, value: "done" });
    expect(heldAtEnd).toBe(true);
    expect(await redis!.exists(`cron-lock:${name}`)).toBe(0); // released
  });

  it.skipIf(!redis)("after ownership is lost, renewal fails, held() turns false and the newer key is untouched", async () => {
    const name = uniq();
    const key = `cron-lock:${name}`;
    let heldAfterLoss = true;
    await withCronLock(name, 300, async (lease) => {
      await redis!.set(key, "newer-token", "PX", 5_000); // another execution now owns it
      await sleep(250); // ≥ 2 renewal attempts
      heldAfterLoss = lease.held();
    }, { renewEveryMs: 100 });
    expect(heldAfterLoss).toBe(false);
    // Neither renewed (TTL would be ≤ 300 ms) nor released by the old run.
    expect(await redis!.get(key)).toBe("newer-token");
    expect(await redis!.pttl(key)).toBeGreaterThan(4_000);
    await redis!.del(key);
  });

  it.skipIf(!redis)("an expired lease is taken by a newer run; the older run can neither renew nor release it", async () => {
    const name = uniq();
    const key = `cron-lock:${name}`;
    let oldHeld = true;
    let releaseOld!: () => void;
    // Old run: 100 ms TTL, first renewal only at 300 ms → expires first (a stalled process).
    const oldRun = withCronLock(name, 100, async (lease) => {
      await new Promise<void>((r) => (releaseOld = r));
      oldHeld = lease.held();
      return "old";
    }, { renewEveryMs: 300 });
    await sleep(150);
    let releaseNew!: () => void;
    let newHeld = false;
    const newRun = withCronLock(name, 5_000, async (lease) => {
      await new Promise<void>((r) => (releaseNew = r));
      newHeld = lease.held();
      return "new";
    }, { renewEveryMs: 10_000 });
    await sleep(400); // the old run's renewal fires and finds the newer token
    const newToken = await redis!.get(key);
    expect(newToken).not.toBeNull();
    expect(await redis!.pttl(key)).toBeGreaterThan(4_000); // not reset to the old 100 ms TTL
    releaseOld();
    expect(await oldRun).toEqual({ ran: true, value: "old" });
    expect(oldHeld).toBe(false);
    expect(await redis!.get(key)).toBe(newToken); // old release did not delete it
    releaseNew();
    expect(await newRun).toEqual({ ran: true, value: "new" });
    expect(newHeld).toBe(true);
    expect(await redis!.exists(key)).toBe(0);
  });

  it.skipIf(!redis)("a job that checks held() stops before its next unit once ownership is lost", async () => {
    const name = uniq();
    const processed: number[] = [];
    const r = await withCronLock(name, 300, async (lease) => {
      for (let unit = 0; unit < 20; unit++) {
        if (!lease.held()) break;
        processed.push(unit);
        if (unit === 2) await redis!.set(`cron-lock:${name}`, "someone-else", "PX", 5_000);
        await sleep(60);
      }
      return processed.length;
    }, { renewEveryMs: 50 });
    expect(r.ran).toBe(true);
    expect(processed.length).toBeGreaterThanOrEqual(3);
    expect(processed.length).toBeLessThan(20);
    await redis!.del(`cron-lock:${name}`);
  });

  it.skipIf(!redis)("cleans up after success: no renewal runs once the job has finished", async () => {
    const spy = vi.spyOn(redis!, "eval");
    await withCronLock(uniq(), 300, async () => sleep(250), { renewEveryMs: 50 });
    const renewalsAtEnd = spy.mock.calls.filter(isRenew).length;
    expect(renewalsAtEnd).toBeGreaterThan(0);
    await sleep(300);
    expect(spy.mock.calls.filter(isRenew).length).toBe(renewalsAtEnd);
    spy.mockRestore();
  });

  it.skipIf(!redis)("cleans up after an error: lease released and no renewal afterwards", async () => {
    const name = uniq();
    const spy = vi.spyOn(redis!, "eval");
    await expect(
      withCronLock(name, 300, async () => {
        await sleep(150);
        throw new Error("boom");
      }, { renewEveryMs: 50 }),
    ).rejects.toThrow("boom");
    const renewalsAtEnd = spy.mock.calls.filter(isRenew).length;
    await sleep(300);
    expect(spy.mock.calls.filter(isRenew).length).toBe(renewalsAtEnd);
    expect(await redis!.exists(`cron-lock:${name}`)).toBe(0);
    spy.mockRestore();
  });
});

describe("attendance-late-sweep route wiring", () => {
  afterEach(() => {
    vi.resetModules();
    vi.doUnmock("@/lib/cron/auth");
    vi.doUnmock("@/lib/cron/lock");
  });

  async function loadRoute(opts: { blocked?: Response | null; ran: boolean }) {
    const guard = vi.fn(async () => opts.blocked ?? null);
    vi.doMock("@/lib/cron/auth", () => ({ guardCronRequest: guard }));
    const lock = vi.fn(async () =>
      opts.ran ? { ran: true, value: { tenants: 0, fired: 0, notLate: 0, skipped: 0, deduped: 0, failed: 0 } } : { ran: false },
    );
    vi.doMock("@/lib/cron/lock", () => ({ withCronLock: lock }));
    const route = await import("@/app/api/cron/attendance-late-sweep/route");
    return { route, guard, lock };
  }

  const req = () => new NextRequest("http://localhost/api/cron/attendance-late-sweep", { method: "POST" });

  it("allows 12 scheduled runs an hour (limit 15, not the default 6)", async () => {
    const { route, guard } = await loadRoute({ ran: true });
    const res = await route.POST(req());
    expect(res.status).toBe(200);
    expect(guard).toHaveBeenCalledWith(expect.anything(), { bucket: "cron.attendance_late_sweep", limit: 15 });
  });

  it("runs under the single-flight lock and skips when a sweep is already running", async () => {
    const { route, lock } = await loadRoute({ ran: false });
    const res = await route.POST(req());
    expect(lock).toHaveBeenCalledWith("attendance-late-sweep", 4 * 60_000, expect.any(Function), { renewEveryMs: 60_000 });
    expect(await res.json()).toEqual({ skipped: "already_running" });
  });

  it("still refuses before taking the lock when the guard blocks (secret / rate limit)", async () => {
    const { route, lock } = await loadRoute({ blocked: new Response(null, { status: 401 }), ran: true });
    const res = await route.POST(req());
    expect(res.status).toBe(401);
    expect(lock).not.toHaveBeenCalled();
  });
});
