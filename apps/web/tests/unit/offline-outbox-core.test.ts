/**
 * SEC-07 — web offline sale outbox: identity binding, retry classification,
 * syncing-lease recovery, cross-tab drain lock, legacy-row quarantine.
 *
 * Runs the real engine (lib/offline/outbox-core.ts) against an in-memory
 * store with the same compare-and-set contract as the IndexedDB one
 * (fake-indexeddb is not installed; the Dexie binding is a thin adapter).
 */
import { describe, expect, it } from "vitest";
import {
  ATTENTION_AFTER_ATTEMPTS,
  LEASE_MS,
  SYNCED_TTL_MS,
  adoptLegacyRow,
  classifyResponse,
  discardRow,
  drain,
  identityFromSession,
  migrateLegacyRow,
  parseRetryAfter,
  queueView,
  retryRow,
  rowBelongsTo,
  withDrainLock,
  type DrainDeps,
  type FetchAnswer,
  type OutboxIdentity,
  type OutboxRow,
  type OutboxStore,
} from "@/lib/offline/outbox-core";

// ── in-memory store ─────────────────────────────────────────────────────────
function memStore(initial: OutboxRow[] = []): OutboxStore & { rows: Map<number, OutboxRow> } {
  const rows = new Map<number, OutboxRow>();
  let next = 1;
  for (const r of initial) {
    const id = r.id ?? next;
    next = Math.max(next, id + 1);
    rows.set(id, structuredClone({ ...r, id }));
  }
  return {
    rows,
    all: async () => [...rows.values()].map((r) => structuredClone(r)),
    get: async (id) => (rows.has(id) ? structuredClone(rows.get(id)!) : undefined),
    add: async (row) => {
      const id = next++;
      rows.set(id, structuredClone({ ...row, id }));
      return id;
    },
    casUpdate: async (id, pred, patch) => {
      const cur = rows.get(id);
      if (!cur || !pred(structuredClone(cur))) return false;
      rows.set(id, { ...cur, ...patch, id });
      return true;
    },
    update: async (id, patch) => {
      const cur = rows.get(id);
      if (cur) rows.set(id, { ...cur, ...patch, id });
    },
    delete: async (id) => {
      rows.delete(id);
    },
  };
}

const A: OutboxIdentity = { tenantId: "T1", userId: "userA", actor: "self" };
const B: OutboxIdentity = { tenantId: "T1", userId: "userB", actor: "self" };
const C_OTHER_TENANT: OutboxIdentity = { tenantId: "T2", userId: "userC", actor: "self" };
const T0 = 1_800_000_000_000;

function row(over: Partial<OutboxRow> = {}): OutboxRow {
  return {
    type: "sale",
    idempotencyKey: `key-${Math.random().toString(36).slice(2)}`,
    tenantId: "T1",
    branchId: "BR1",
    userId: "userA",
    actor: "self",
    payload: { lines: [{ productId: "p", quantity: 1, pricePerUnit: 10 }], options: { invoiceId: "INV-1", customerPhone: "01000000000" } },
    status: "pending",
    attempts: 0,
    createdAt: T0,
    updatedAt: T0,
    ...over,
  };
}

interface Harness {
  deps: DrainDeps;
  sent: OutboxRow[];
  clock: { t: number };
}

function harness(
  store: OutboxStore,
  me: OutboxIdentity | null,
  answer: (r: OutboxRow) => FetchAnswer | Error = () => ({ status: 201, body: { invoiceId: "INV-1" } }),
): Harness {
  const sent: OutboxRow[] = [];
  const clock = { t: T0 + 1000 };
  const deps: DrainDeps = {
    store,
    currentIdentity: async () => me,
    send: async (r) => {
      sent.push(r);
      const a = answer(r);
      if (a instanceof Error) throw a;
      return a;
    },
    now: () => clock.t,
    sleep: async (ms) => {
      clock.t += ms;
    },
    isOnline: () => true,
    sessionEpoch: () => 0,
    paceMs: 0,
  };
  return { deps, sent, clock };
}

// ── identity binding ───────────────────────────────────────────────────────
describe("SEC-07 identity binding", () => {
  it("user A's queued sale is NOT submitted while user B is signed in, and stays pending untouched", async () => {
    const store = memStore([row({ id: 1, userId: "userA" })]);
    const h = harness(store, B);
    const res = await drain(h.deps);
    expect(h.sent).toHaveLength(0);
    expect(res.attempted).toBe(0);
    const r = store.rows.get(1)!;
    expect(r.status).toBe("pending");
    expect(r.attempts).toBe(0);
    expect(r.payload).not.toBeNull();
  });

  it("A's rows go out once A signs back in", async () => {
    const store = memStore([row({ id: 1 }), row({ id: 2, userId: "userB" })]);
    const h = harness(store, A);
    await drain(h.deps);
    expect(h.sent.map((r) => r.id)).toEqual([1]);
    expect(store.rows.get(1)!.status).toBe("synced");
    expect(store.rows.get(2)!.status).toBe("pending");
  });

  it("another tenant's rows are never sent", async () => {
    const store = memStore([row({ id: 1 })]);
    const h = harness(store, C_OTHER_TENANT);
    await drain(h.deps);
    expect(h.sent).toHaveLength(0);
  });

  it("rows rung up under an impersonation session never drain under the owner's own session", async () => {
    const store = memStore([row({ id: 1, actor: "imp:sess-1" })]);
    const h = harness(store, A);
    await drain(h.deps);
    expect(h.sent).toHaveLength(0);
    const h2 = harness(store, { ...A, actor: "imp:sess-1" });
    await drain(h2.deps);
    expect(h2.sent).toHaveLength(1);
  });

  it("nothing is sent without a server-confirmed session", async () => {
    const store = memStore([row({ id: 1 })]);
    const h = harness(store, null);
    const res = await drain(h.deps);
    expect(res.stopped).toBe("no-session");
    expect(h.sent).toHaveLength(0);
  });

  it("a sign-out / account switch mid-drain stops before the next row", async () => {
    const store = memStore([row({ id: 1, createdAt: T0 }), row({ id: 2, createdAt: T0 + 1 })]);
    let epoch = 0;
    const h = harness(store, A, () => {
      epoch += 1; // sign-out happens while the first POST is in flight
      return { status: 201, body: {} };
    });
    h.deps.sessionEpoch = () => epoch;
    const res = await drain(h.deps);
    expect(res.stopped).toBe("identity-changed");
    expect(h.sent.map((r) => r.id)).toEqual([1]);
    expect(store.rows.get(2)!.status).toBe("pending");
  });

  it("identityFromSession reads user, tenant and impersonation session", () => {
    expect(identityFromSession({ user: { id: "u", tenantId: "t" } })).toEqual({ tenantId: "t", userId: "u", actor: "self" });
    expect(identityFromSession({ user: { id: "u", tenantId: "t" }, impersonation: { sessionId: "s" } })).toEqual({
      tenantId: "t",
      userId: "u",
      actor: "imp:s",
    });
    expect(identityFromSession({})).toBeNull();
    expect(identityFromSession(null)).toBeNull();
    expect(identityFromSession({ user: { id: "u", tenantId: null } })).toBeNull();
  });

  it("rowBelongsTo never matches a row without a user", () => {
    expect(rowBelongsTo({ tenantId: "T1", userId: undefined }, A)).toBe(false);
  });

  it("the replayed request carries the row's own fixed Idempotency-Key and unchanged payload", async () => {
    const r = row({ id: 1, idempotencyKey: "fixed-key-123" });
    const store = memStore([r]);
    const h = harness(store, A, () => new Error("network down"));
    await drain(h.deps);
    h.clock.t += 60 * 60_000;
    const h2 = harness(store, A);
    h2.clock.t = h.clock.t;
    await drain(h2.deps);
    expect(h.sent[0].idempotencyKey).toBe("fixed-key-123");
    expect(h2.sent[0].idempotencyKey).toBe("fixed-key-123");
    expect(h2.sent[0].payload).toEqual(r.payload);
  });
});

// ── retry classification ───────────────────────────────────────────────────
describe("SEC-07 retry classification", () => {
  it.each([
    [401, "session"],
    [402, "forbidden"],
    [403, "forbidden"],
    [408, "transient"],
    [429, "throttled"],
    [500, "transient"],
    [502, "transient"],
    [503, "transient"],
    [404, "transient"],
    [400, "rejected"],
    [409, "rejected"],
    [422, "rejected"],
    [201, "synced"],
  ])("HTTP %i → %s", (status, kind) => {
    expect(classifyResponse(status, { error: "SOME_CODE" }, null, T0).kind).toBe(kind);
  });

  it("keeps the server's machine code and message", () => {
    const o = classifyResponse(400, { error: "INSUFFICIENT_STOCK", detail: {} }, null, T0);
    expect(o).toMatchObject({ kind: "rejected", code: "INSUFFICIENT_STOCK", message: "INSUFFICIENT_STOCK" });
    const o2 = classifyResponse(409, { error: "هذه الفاتورة كانت مُسجَّلة لفرع آخر" }, null, T0);
    expect(o2).toMatchObject({ kind: "rejected", code: undefined });
    expect((o2 as { message: string }).message).toContain("فرع");
  });

  it("parses Retry-After seconds and dates, bounded", () => {
    expect(parseRetryAfter("30", T0)).toBe(30_000);
    expect(parseRetryAfter(new Date(T0 + 90_000).toUTCString(), T0)).toBeGreaterThanOrEqual(89_000);
    expect(parseRetryAfter(null, T0)).toBe(60_000);
    expect(parseRetryAfter("999999", T0)).toBe(30 * 60_000);
  });

  it("401 keeps the row pending, does not count the attempt, and stops the drain", async () => {
    const store = memStore([row({ id: 1, createdAt: T0 }), row({ id: 2, createdAt: T0 + 1 })]);
    const h = harness(store, A, () => ({ status: 401, body: { error: "UNAUTHENTICATED" } }));
    const res = await drain(h.deps);
    expect(res.stopped).toBe("session");
    expect(h.sent).toHaveLength(1);
    expect(store.rows.get(1)).toMatchObject({ status: "pending", attempts: 0, lastStatus: 401 });
    expect(store.rows.get(2)!.status).toBe("pending");
  });

  it("403 (e.g. missing override_price / backdate_sales / oversell permission) stays pending, flagged with the server's reason, retried later", async () => {
    const store = memStore([row({ id: 1 })]);
    const h = harness(store, A, () => ({ status: 403, body: { error: "PRICE_OVERRIDE_FORBIDDEN" } }));
    await drain(h.deps);
    const r = store.rows.get(1)!;
    expect(r).toMatchObject({ status: "pending", attention: true, errorCode: "PRICE_OVERRIDE_FORBIDDEN", lastStatus: 403 });
    expect(r.nextAttemptAt).toBeGreaterThan(h.clock.t);
    // Not due yet → not re-sent on the next drain.
    const h2 = harness(store, A);
    h2.clock.t = h.clock.t + 1000;
    await drain(h2.deps);
    expect(h2.sent).toHaveLength(0);
    // Once due, it retries on its own (permission granted back).
    h2.clock.t = r.nextAttemptAt! + 1;
    await drain(h2.deps);
    expect(store.rows.get(1)!.status).toBe("synced");
  });

  it("429 stops the drain and honours Retry-After", async () => {
    const store = memStore([row({ id: 1, createdAt: T0 }), row({ id: 2, createdAt: T0 + 1 })]);
    const h = harness(store, A, () => ({ status: 429, body: { error: "RATE_LIMITED" }, retryAfter: "120" }));
    const res = await drain(h.deps);
    expect(res.stopped).toBe("throttled");
    expect(h.sent).toHaveLength(1);
    const r = store.rows.get(1)!;
    expect(r.status).toBe("pending");
    expect(r.nextAttemptAt).toBe(h.clock.t + 120_000);
    expect(store.rows.get(2)!.status).toBe("pending");
  });

  it("5xx and network errors keep the row pending with growing back-off — never failed automatically", async () => {
    const store = memStore([row({ id: 1 })]);
    const h = harness(store, A, () => ({ status: 503, body: null }));
    let last = 0;
    for (let i = 0; i < 12; i++) {
      await drain(h.deps);
      const r = store.rows.get(1)!;
      expect(r.status).toBe("pending");
      const wait = r.nextAttemptAt! - h.clock.t;
      expect(wait).toBeGreaterThanOrEqual(last);
      expect(wait).toBeLessThanOrEqual(10 * 60_000);
      last = wait;
      h.clock.t = r.nextAttemptAt! + 1;
    }
    const r = store.rows.get(1)!;
    expect(r.attempts).toBe(12);
    expect(r.attention).toBe(true); // flagged after ATTENTION_AFTER_ATTEMPTS
    expect(ATTENTION_AFTER_ATTEMPTS).toBeLessThan(12);
  });

  it("a network error stops the drain (we are probably offline again)", async () => {
    const store = memStore([row({ id: 1, createdAt: T0 }), row({ id: 2, createdAt: T0 + 1 })]);
    const h = harness(store, A, () => new TypeError("Failed to fetch"));
    const res = await drain(h.deps);
    expect(res.stopped).toBe("network");
    expect(store.rows.get(1)).toMatchObject({ status: "pending", attempts: 1, lastStatus: 0 });
    expect(store.rows.get(2)!.attempts).toBe(0);
  });

  it("a definitive 400/409/422 becomes `failed` with the message — kept, not deleted", async () => {
    const store = memStore([row({ id: 1 })]);
    const h = harness(store, A, () => ({ status: 400, body: { error: "INSUFFICIENT_STOCK" } }));
    await drain(h.deps);
    expect(store.rows.get(1)).toMatchObject({ status: "failed", errorCode: "INSUFFICIENT_STOCK", attention: true });
    expect(store.rows.get(1)!.payload).not.toBeNull();
    // A later drain does not retry it on its own.
    await drain(h.deps);
    expect(h.sent).toHaveLength(1);
  });

  it("a synced row's payload (customer phone) is dropped at once and the row is purged after its TTL", async () => {
    const store = memStore([row({ id: 1 })]);
    const h = harness(store, A);
    await drain(h.deps);
    expect(store.rows.get(1)).toMatchObject({ status: "synced", payload: null, syncedInvoiceId: "INV-1" });
    h.clock.t += SYNCED_TTL_MS + 1;
    await drain(h.deps);
    expect(store.rows.has(1)).toBe(false);
  });

  it("drains oldest first and paces requests", async () => {
    const store = memStore([row({ id: 1, createdAt: T0 + 5 }), row({ id: 2, createdAt: T0 })]);
    const h = harness(store, A);
    h.deps.paceMs = 1100;
    const t0 = h.clock.t;
    await drain(h.deps);
    expect(h.sent.map((r) => r.id)).toEqual([2, 1]);
    expect(h.clock.t - t0).toBe(1100);
  });
});

// ── syncing lease recovery ─────────────────────────────────────────────────
describe("SEC-07 syncing-lease recovery", () => {
  it("a row stuck in `syncing` after its lease expired is reclaimed and re-sent under the same key", async () => {
    const store = memStore([row({ id: 1, status: "syncing", leaseUntil: T0 + 10, idempotencyKey: "k-stuck" })]);
    const h = harness(store, A);
    h.clock.t = T0 + 11;
    await drain(h.deps);
    expect(h.sent.map((r) => r.idempotencyKey)).toEqual(["k-stuck"]);
    expect(store.rows.get(1)!.status).toBe("synced");
  });

  it("a live lease is left alone (another tab is still sending it)", async () => {
    const store = memStore([row({ id: 1, status: "syncing", leaseUntil: T0 + LEASE_MS })]);
    const h = harness(store, A);
    h.clock.t = T0 + 1000;
    await drain(h.deps);
    expect(h.sent).toHaveLength(0);
    expect(store.rows.get(1)!.status).toBe("syncing");
  });

  it("a legacy `syncing` row with no lease field is reclaimed by updatedAt + LEASE_MS", async () => {
    const store = memStore([row({ id: 1, status: "syncing", leaseUntil: undefined, updatedAt: T0 })]);
    const h = harness(store, A);
    h.clock.t = T0 + LEASE_MS + 1;
    await drain(h.deps);
    expect(h.sent).toHaveLength(1);
  });

  it("another user's expired lease goes back to pending but is not sent", async () => {
    const store = memStore([row({ id: 1, status: "syncing", leaseUntil: T0, userId: "userA" })]);
    const h = harness(store, B);
    h.clock.t = T0 + 1;
    await drain(h.deps);
    expect(h.sent).toHaveLength(0);
    expect(store.rows.get(1)!.status).toBe("pending");
  });

  it("claiming is compare-and-set: two concurrent drains send each row once", async () => {
    const store = memStore([row({ id: 1, createdAt: T0 }), row({ id: 2, createdAt: T0 + 1 }), row({ id: 3, createdAt: T0 + 2 })]);
    const h1 = harness(store, A);
    const h2 = harness(store, A);
    await Promise.all([drain(h1.deps), drain(h2.deps)]);
    const ids = [...h1.sent, ...h2.sent].map((r) => r.id).sort();
    expect(ids).toEqual([1, 2, 3]);
  });
});

// ── cross-tab lock ─────────────────────────────────────────────────────────
describe("SEC-07 cross-tab drain lock", () => {
  function lsMock() {
    const m = new Map<string, string>();
    return {
      getItem: (k: string) => m.get(k) ?? null,
      setItem: (k: string, v: string) => void m.set(k, v),
      removeItem: (k: string) => void m.delete(k),
    };
  }

  it("Web Locks: a second tab gets null while the first holds the lock", async () => {
    let held = false;
    const locks = {
      async request<T>(_n: string, _o: { ifAvailable: boolean }, cb: (lock: unknown) => Promise<T>): Promise<T> {
        if (held) return cb(null);
        held = true;
        try {
          return await cb({});
        } finally {
          held = false;
        }
      },
    };
    const env = (owner: string) => ({ locks, now: () => T0, sleep: async () => undefined, ownerId: owner });
    let inner: Promise<string | null> | null = null;
    const first = await withDrainLock(env("tab1"), async () => {
      inner = withDrainLock(env("tab2"), async () => "tab2 ran");
      return "tab1 ran";
    });
    expect(first).toBe("tab1 ran");
    expect(await inner).toBeNull();
  });

  it("localStorage lease fallback: busy while another owner's lease is live, free after expiry or release", async () => {
    const ls = lsMock();
    const clock = { t: T0 };
    const env = (owner: string) => ({ locks: null, storage: ls, now: () => clock.t, sleep: async () => undefined, ownerId: owner });
    let second: string | null | undefined;
    await withDrainLock(env("tab1"), async () => {
      second = await withDrainLock(env("tab2"), async () => "tab2");
      return "tab1";
    });
    expect(second).toBeNull();
    // Released → tab2 may run.
    expect(await withDrainLock(env("tab2"), async () => "tab2")).toBe("tab2");
    // A crashed tab's lease (never released) expires.
    ls.setItem("storo:outbox-drain-lease:v1", JSON.stringify({ owner: "dead", until: clock.t + LEASE_MS }));
    expect(await withDrainLock(env("tab3"), async () => "tab3")).toBeNull();
    clock.t += LEASE_MS + 1;
    expect(await withDrainLock(env("tab3"), async () => "tab3")).toBe("tab3");
  });

  it("localStorage race: the tab whose write lost does not run", async () => {
    const ls = lsMock();
    const env = {
      locks: null,
      storage: ls,
      now: () => T0,
      // While tab1 waits to confirm, tab2 overwrites the lease.
      sleep: async () => ls.setItem("storo:outbox-drain-lease:v1", JSON.stringify({ owner: "tab2", until: T0 + LEASE_MS })),
      ownerId: "tab1",
    };
    expect(await withDrainLock(env, async () => "tab1")).toBeNull();
  });
});

// ── legacy rows ────────────────────────────────────────────────────────────
describe("SEC-07 legacy rows (queued before identity binding)", () => {
  it("the v2 migration quarantines unsent rows without a user, keeps them, and drops stored responses", () => {
    for (const status of ["pending", "syncing", "failed"] as const) {
      const r = migrateLegacyRow(row({ userId: undefined, actor: undefined, status, syncedResponse: { customerPhone: "x" } }));
      expect(r.status).toBe("quarantined");
      expect(r.quarantineReason).toBe("legacy");
      expect(r.payload).not.toBeNull();
      expect(r.syncedResponse).toBeUndefined();
    }
    const synced = migrateLegacyRow(row({ userId: undefined, status: "synced", syncedResponse: {} }));
    expect(synced.status).toBe("synced");
    expect(synced.payload).toBeNull();
    const modern = migrateLegacyRow(row({ status: "pending" }));
    expect(modern.status).toBe("pending");
  });

  it("quarantined rows are never auto-submitted, for anyone", async () => {
    const store = memStore([row({ id: 1, userId: undefined, status: "quarantined", quarantineReason: "legacy" })]);
    for (const me of [A, B, C_OTHER_TENANT]) {
      const h = harness(store, me);
      await drain(h.deps);
      expect(h.sent).toHaveLength(0);
    }
    expect(store.rows.get(1)!.status).toBe("quarantined");
  });

  it("a same-store user can explicitly adopt one (then it is sent under them); another store cannot", async () => {
    const store = memStore([row({ id: 1, userId: undefined, actor: undefined, status: "quarantined", quarantineReason: "legacy" })]);
    expect(await adoptLegacyRow(store, 1, C_OTHER_TENANT, T0)).toBe(false);
    expect(await adoptLegacyRow(store, 1, B, T0)).toBe(true);
    expect(store.rows.get(1)).toMatchObject({ status: "pending", userId: "userB", actor: "self" });
    const h = harness(store, B);
    await drain(h.deps);
    expect(h.sent).toHaveLength(1);
  });

  it("discard is explicit and limited to the user's own rows or the store's legacy rows", async () => {
    const store = memStore([
      row({ id: 1, userId: "userA", status: "failed" }),
      row({ id: 2, userId: undefined, status: "quarantined" }),
      row({ id: 3, userId: "userA", status: "pending" }),
    ]);
    expect(await discardRow(store, 1, B)).toBe(false); // not B's
    expect(await discardRow(store, 2, C_OTHER_TENANT)).toBe(false); // other store
    expect(await discardRow(store, 1, A)).toBe(true);
    expect(await discardRow(store, 2, B)).toBe(true);
    expect([...store.rows.keys()]).toEqual([3]);
  });

  it("retry only works on the user's own rows and resets the back-off", async () => {
    const store = memStore([row({ id: 1, status: "failed", attention: true, nextAttemptAt: T0 + 999_999 })]);
    expect(await retryRow(store, 1, B, T0)).toBe(false);
    expect(await retryRow(store, 1, A, T0)).toBe(true);
    expect(store.rows.get(1)).toMatchObject({ status: "pending", nextAttemptAt: 0, attention: false });
  });

  it("the queue view shows full rows only to their owner; others get a count", () => {
    const rows = [
      row({ id: 1, userId: "userA" }),
      row({ id: 2, userId: "userB" }),
      row({ id: 3, userId: undefined, status: "quarantined" }),
      row({ id: 4, tenantId: "T2", userId: "userC" }),
      row({ id: 5, tenantId: "T2", userId: undefined, status: "quarantined" }),
    ];
    const vA = queueView(rows, A);
    expect(vA.mine.map((r) => r.id)).toEqual([1]);
    expect(vA.legacy.map((r) => r.id)).toEqual([3]);
    expect(vA.otherAccounts).toBe(3); // B's, C's and the other store's legacy row
    const vNone = queueView(rows, null);
    expect(vNone.mine).toEqual([]);
    expect(vNone.legacy).toEqual([]);
    expect(vNone.otherAccounts).toBe(5);
  });
});
