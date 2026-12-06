// Offline sale outbox — the storage-independent engine (SEC-07).
//
// Everything that decides WHETHER and HOW a queued sale is sent lives here,
// with no Dexie, no React and no DOM globals, so it is unit-tested directly
// (tests/unit/offline-outbox-core.test.ts). lib/offline/outbox.ts binds it to
// IndexedDB and the browser.
//
// Guarantees:
//   1. Identity binding. Every row carries the tenant, the user and the
//      session kind ("self", or "imp:<impersonation session id>") it was rung
//      up under. A drain first asks the server who the CURRENT session is
//      (lib/offline/outbox.ts → /api/auth/session) and sends only that
//      identity's rows. User A's sales are never submitted with user B's
//      cookie; they wait, untouched, until A signs back in.
//   2. Legacy rows (queued before identity binding existed) carry no user.
//      They are QUARANTINED — never sent automatically, never deleted
//      silently. A signed-in member of the same store sees them and either
//      sends them under their own account (explicit action) or discards them
//      (explicit, confirmed action).
//   3. No silent loss. Only a definitive business rejection (400 / 409 / 422
//      — validation, stock, idempotency mismatch, …) moves a row to `failed`,
//      and a failed row stays visible with the server's message until its own
//      user retries or discards it. 401 / 402 / 403 / 408 / 429 / 5xx /
//      network errors keep the row `pending` with a back-off (429 honours
//      Retry-After). A 403 is flagged `attention` so the cashier sees it (a
//      permission may be granted back; the sale retries on its own then).
//   4. Crash safety. A row is claimed `syncing` with a lease. A tab that dies
//      mid-POST leaves a row whose lease expires; the next drain puts it back
//      to `pending`. Re-sending is safe: the row's Idempotency-Key is fixed at
//      enqueue time and the cart route dedupes on (tenant, key) with a
//      fingerprint over (user, body), backed by a UNIQUE index.
//   5. One drainer at a time across tabs (Web Locks, with a localStorage
//      lease as the fallback). Row claims are compare-and-set as well, so the
//      lock is defence in depth, not the only guard.
//   6. The payload is the exact body the live POST would have sent, replayed
//      through the same authoritative endpoint. Nothing in a row is trusted
//      beyond what that endpoint already validates for a live sale.
//   7. Retention. A synced row's payload (customer name / phone, payer
//      hints) is dropped the moment the server confirms it, and the row is
//      deleted shortly after.

export type OutboxStatus = "pending" | "syncing" | "synced" | "failed" | "quarantined";

/** Which kind of session rang the sale up. An admin impersonating the owner
 *  shares the owner's user id, so the impersonation session is part of the
 *  identity: such rows never drain under the owner's own session. */
export type OutboxActor = "self" | `imp:${string}`;

export interface OutboxIdentity {
  tenantId: string;
  userId: string;
  actor: OutboxActor;
}

export interface OutboxRow {
  id?: number;
  type: "sale";
  /** Fixed at enqueue; the server dedupes replays on it. Never regenerated. */
  idempotencyKey: string;
  tenantId: string;
  branchId: string;
  /** Who rang the sale up. Absent only on legacy rows (Dexie v1). */
  userId?: string;
  actor?: OutboxActor;
  /** The exact JSON body for the cart endpoint. Dropped once synced. */
  payload: unknown;
  status: OutboxStatus;
  createdAt: number;
  updatedAt: number;
  attempts: number;
  /** Human-readable reason from the server (or the network) for the last
   *  unsuccessful attempt. */
  lastError?: string;
  /** Machine code from the server body (`error`), when it sent one. */
  errorCode?: string;
  /** HTTP status of the last attempt (0 = network error / timeout). */
  lastStatus?: number;
  /** Earliest time the drainer may try this row again (back-off). */
  nextAttemptAt?: number;
  /** While `syncing`: the claim expires at this time and may be reclaimed. */
  leaseUntil?: number;
  /** A pending row a person should look at (403 permission refusal, or many
   *  failed attempts). It still retries on its own. */
  attention?: boolean;
  quarantineReason?: "legacy";
  /** Invoice id of the synced sale — the only thing kept after sync. */
  syncedInvoiceId?: string;
  /** Legacy (v1) field. Never written any more; stripped by the migration. */
  syncedResponse?: unknown;
}

// ── tunables ────────────────────────────────────────────────────────────────

/** How long a claimed row stays `syncing` before another drain may reclaim it.
 *  Longer than REQUEST_TIMEOUT_MS so a live request is never reclaimed. */
export const LEASE_MS = 2 * 60_000;
export const REQUEST_TIMEOUT_MS = 45_000;
/** Synced rows (payload already stripped) are deleted after this. */
export const SYNCED_TTL_MS = 60_000;
/** Minimum gap between two POSTs of one drain: the cart route shares the
 *  tenant's 60 writes/min bucket with every other write. */
export const PACE_MS = 1_100;
const BACKOFF_BASE_MS = 5_000;
const BACKOFF_MAX_MS = 10 * 60_000;
const FORBIDDEN_RETRY_MS = 5 * 60_000;
const DEFAULT_RETRY_AFTER_MS = 60_000;
const MAX_RETRY_AFTER_MS = 30 * 60_000;
/** After this many transient failures a pending row is flagged for a human. */
export const ATTENTION_AFTER_ATTEMPTS = 5;

// ── identity ────────────────────────────────────────────────────────────────

export function isOutboxIdentity(v: unknown): v is OutboxIdentity {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.tenantId === "string" && o.tenantId.length > 0 &&
    typeof o.userId === "string" && o.userId.length > 0 &&
    (o.actor === "self" || (typeof o.actor === "string" && /^imp:.+/.test(o.actor)))
  );
}

/** Build the identity from a NextAuth session body (`/api/auth/session`).
 *  Null when there is no signed-in tenant member. */
export function identityFromSession(session: unknown): OutboxIdentity | null {
  if (!session || typeof session !== "object") return null;
  const s = session as { user?: { id?: unknown; tenantId?: unknown }; impersonation?: { sessionId?: unknown } | null };
  const userId = s.user?.id;
  const tenantId = s.user?.tenantId;
  if (typeof userId !== "string" || !userId || typeof tenantId !== "string" || !tenantId) return null;
  const imp = s.impersonation?.sessionId;
  const actor: OutboxActor = typeof imp === "string" && imp ? `imp:${imp}` : "self";
  return { tenantId, userId, actor };
}

/** Does this row belong to this identity (and may therefore be sent with its
 *  cookie, or acted on by it)? Legacy rows without a user never match. */
export function rowBelongsTo(row: Pick<OutboxRow, "tenantId" | "userId" | "actor">, id: OutboxIdentity): boolean {
  return (
    !!row.userId &&
    row.tenantId === id.tenantId &&
    row.userId === id.userId &&
    (row.actor ?? "self") === id.actor
  );
}

// ── legacy migration (Dexie v1 → v2) ───────────────────────────────────────

/** Transform one v1 row in place for the v2 schema. Rows without a user are
 *  quarantined unless they had already synced; nothing is deleted. The stored
 *  server response (which repeated the customer's details) is dropped. */
export function migrateLegacyRow(row: OutboxRow): OutboxRow {
  delete row.syncedResponse;
  if (row.userId) return row;
  if (row.status === "synced") {
    // Already on the server: keep nothing personal, let the GC remove it.
    row.payload = null;
    return row;
  }
  row.status = "quarantined";
  row.quarantineReason = "legacy";
  delete row.leaseUntil;
  delete row.nextAttemptAt;
  return row;
}

// ── response classification ────────────────────────────────────────────────

export type Outcome =
  | { kind: "synced"; invoiceId?: string }
  /** Definitive business refusal: needs a person; never retried on its own. */
  | { kind: "rejected"; status: number; code?: string; message: string }
  /** The session is gone (401): stop the whole drain, keep everything. */
  | { kind: "session"; status: number; code?: string; message: string }
  /** Permission / plan wall (402, 403): keep pending, flag, retry later. */
  | { kind: "forbidden"; status: number; code?: string; message: string }
  /** 429: stop the drain until Retry-After. */
  | { kind: "throttled"; status: number; retryAfterMs: number; message: string }
  /** 408, 5xx, other 4xx, network: keep pending with back-off. */
  | { kind: "transient"; status: number; code?: string; message: string };

const MACHINE_CODE = /^[A-Z][A-Z0-9_]{2,63}$/;

function errorParts(body: unknown, status: number): { code?: string; message: string } {
  const b = (body && typeof body === "object" ? body : {}) as { error?: unknown; message?: unknown };
  const err = typeof b.error === "string" ? b.error.slice(0, 300) : undefined;
  const msg = typeof b.message === "string" ? b.message.slice(0, 300) : undefined;
  const code = err && MACHINE_CODE.test(err) ? err : undefined;
  return { code, message: msg ?? err ?? `HTTP ${status}` };
}

/** Parse Retry-After (seconds or an HTTP date). Bounded. */
export function parseRetryAfter(header: string | null | undefined, now: number): number {
  if (!header) return DEFAULT_RETRY_AFTER_MS;
  const secs = Number(header);
  let ms: number;
  if (Number.isFinite(secs)) ms = secs * 1000;
  else {
    const at = Date.parse(header);
    ms = Number.isFinite(at) ? at - now : DEFAULT_RETRY_AFTER_MS;
  }
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(1_000, ms));
}

/** Map an HTTP answer to what the outbox does with the row. */
export function classifyResponse(
  status: number,
  body: unknown,
  retryAfter: string | null | undefined,
  now: number,
): Outcome {
  if (status >= 200 && status < 300) {
    const inv = body && typeof body === "object" ? (body as { invoiceId?: unknown }).invoiceId : undefined;
    return { kind: "synced", invoiceId: typeof inv === "string" ? inv : undefined };
  }
  const { code, message } = errorParts(body, status);
  if (status === 401) return { kind: "session", status, code, message };
  if (status === 402 || status === 403) return { kind: "forbidden", status, code, message };
  if (status === 429) return { kind: "throttled", status, retryAfterMs: parseRetryAfter(retryAfter, now), message };
  if (status === 400 || status === 409 || status === 422) return { kind: "rejected", status, code, message };
  return { kind: "transient", status, code, message };
}

/** Exponential back-off with a cap; deterministic (no jitter needed: one
 *  drainer per browser). */
export function backoffMs(attempts: number): number {
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1));
}

// ── storage contract ───────────────────────────────────────────────────────

export interface OutboxStore {
  all(): Promise<OutboxRow[]>;
  get(id: number): Promise<OutboxRow | undefined>;
  add(row: OutboxRow): Promise<number>;
  /** Atomically apply `patch` iff `pred(current row)` holds. Must be a single
   *  read-modify-write transaction (IndexedDB serialises those across tabs). */
  casUpdate(id: number, pred: (r: OutboxRow) => boolean, patch: Partial<OutboxRow>): Promise<boolean>;
  update(id: number, patch: Partial<OutboxRow>): Promise<void>;
  delete(id: number): Promise<void>;
}

// ── drain ──────────────────────────────────────────────────────────────────

export interface FetchAnswer {
  status: number;
  body: unknown;
  retryAfter?: string | null;
}

export interface DrainDeps {
  store: OutboxStore;
  /** Who is signed in RIGHT NOW, from a trusted server source. Null = nobody
   *  (or unknown): nothing is sent. */
  currentIdentity(): Promise<OutboxIdentity | null>;
  /** POST one row. Throws on a network error / timeout. */
  send(row: OutboxRow): Promise<FetchAnswer>;
  now(): number;
  sleep(ms: number): Promise<void>;
  isOnline(): boolean;
  /** Changes whenever this browser signs out / switches account; a drain
   *  that sees it change stops before the next row. */
  sessionEpoch(): number;
  /** Optional: renew the cross-tab lock between rows. */
  heartbeat?(): void;
  paceMs?: number;
}

export interface DrainResult {
  attempted: number;
  synced: number;
  rejected: number;
  retrying: number;
  stopped?: "offline" | "no-session" | "session" | "throttled" | "network" | "identity-changed";
}

/** Put rows whose `syncing` lease expired back to `pending`. */
export async function reclaimExpiredLeases(store: OutboxStore, now: number): Promise<number> {
  let n = 0;
  for (const r of await store.all()) {
    if (r.status !== "syncing" || r.id == null) continue;
    const until = r.leaseUntil ?? r.updatedAt + LEASE_MS;
    if (until > now) continue;
    const ok = await store.casUpdate(
      r.id,
      (cur) => cur.status === "syncing" && (cur.leaseUntil ?? cur.updatedAt + LEASE_MS) <= now,
      { status: "pending", leaseUntil: undefined, updatedAt: now },
    );
    if (ok) n += 1;
  }
  return n;
}

/** Delete synced rows past their short confirmation window. */
export async function gcSynced(store: OutboxStore, now: number): Promise<void> {
  for (const r of await store.all()) {
    if (r.status === "synced" && r.id != null && now - r.updatedAt >= SYNCED_TTL_MS) await store.delete(r.id);
  }
}

export async function drain(deps: DrainDeps): Promise<DrainResult> {
  const res: DrainResult = { attempted: 0, synced: 0, rejected: 0, retrying: 0 };
  if (!deps.isOnline()) return { ...res, stopped: "offline" };
  const { store } = deps;
  const startEpoch = deps.sessionEpoch();

  await reclaimExpiredLeases(store, deps.now());
  await gcSynced(store, deps.now());

  const me = await deps.currentIdentity();
  if (!me) return { ...res, stopped: "no-session" };

  const now0 = deps.now();
  const due = (await store.all())
    .filter((r) => r.status === "pending" && rowBelongsTo(r, me) && (r.nextAttemptAt ?? 0) <= now0)
    .sort((a, b) => a.createdAt - b.createdAt || (a.id ?? 0) - (b.id ?? 0));

  let first = true;
  for (const row of due) {
    if (row.id == null) continue;
    if (deps.sessionEpoch() !== startEpoch) return { ...res, stopped: "identity-changed" };
    if (!first) await deps.sleep(deps.paceMs ?? PACE_MS);
    first = false;
    deps.heartbeat?.();

    const t = deps.now();
    const claimed = await store.casUpdate(
      row.id,
      (cur) => cur.status === "pending" && rowBelongsTo(cur, me),
      { status: "syncing", leaseUntil: t + LEASE_MS, updatedAt: t },
    );
    if (!claimed) continue; // another drainer took it, or it changed
    const current = (await store.get(row.id)) ?? row;
    res.attempted += 1;

    let outcome: Outcome;
    try {
      const a = await deps.send(current);
      outcome = classifyResponse(a.status, a.body, a.retryAfter, deps.now());
    } catch (err) {
      outcome = {
        kind: "transient",
        status: 0,
        message: err instanceof Error && err.message ? err.message.slice(0, 200) : "network error",
      };
    }

    const at = deps.now();
    const attempts = current.attempts + 1;
    switch (outcome.kind) {
      case "synced":
        await store.update(row.id, {
          status: "synced",
          payload: null, // customer details leave the device with the sync
          syncedInvoiceId: outcome.invoiceId,
          attempts,
          leaseUntil: undefined,
          lastError: undefined,
          errorCode: undefined,
          lastStatus: 201,
          attention: false,
          updatedAt: at,
        });
        res.synced += 1;
        break;
      case "rejected":
        await store.update(row.id, {
          status: "failed",
          attempts,
          leaseUntil: undefined,
          lastError: outcome.message,
          errorCode: outcome.code,
          lastStatus: outcome.status,
          attention: true,
          updatedAt: at,
        });
        res.rejected += 1;
        break;
      case "session":
        // Not this row's fault: do not count the attempt.
        await store.update(row.id, {
          status: "pending",
          leaseUntil: undefined,
          lastError: outcome.message,
          errorCode: outcome.code,
          lastStatus: outcome.status,
          updatedAt: at,
        });
        return { ...res, retrying: res.retrying + 1, stopped: "session" };
      case "forbidden":
        await store.update(row.id, {
          status: "pending",
          attempts,
          leaseUntil: undefined,
          nextAttemptAt: at + Math.max(FORBIDDEN_RETRY_MS, backoffMs(attempts)),
          lastError: outcome.message,
          errorCode: outcome.code,
          lastStatus: outcome.status,
          attention: true,
          updatedAt: at,
        });
        res.retrying += 1;
        break;
      case "throttled":
        await store.update(row.id, {
          status: "pending",
          leaseUntil: undefined,
          nextAttemptAt: at + outcome.retryAfterMs,
          lastError: outcome.message,
          lastStatus: outcome.status,
          updatedAt: at,
        });
        return { ...res, retrying: res.retrying + 1, stopped: "throttled" };
      case "transient":
        await store.update(row.id, {
          status: "pending",
          attempts,
          leaseUntil: undefined,
          nextAttemptAt: at + backoffMs(attempts),
          lastError: outcome.message,
          errorCode: outcome.code,
          lastStatus: outcome.status,
          attention: attempts >= ATTENTION_AFTER_ATTEMPTS ? true : current.attention,
          updatedAt: at,
        });
        res.retrying += 1;
        // A network error most likely means we are offline again: stop.
        if (outcome.status === 0) return { ...res, stopped: "network" };
        break;
    }
  }
  return res;
}

// ── user actions ───────────────────────────────────────────────────────────

/** Manual "retry now" on one of the signed-in user's own failed / waiting
 *  rows. The payload (and Idempotency-Key) are unchanged: the server decides
 *  again from scratch. */
export async function retryRow(store: OutboxStore, id: number, me: OutboxIdentity, now: number): Promise<boolean> {
  return store.casUpdate(
    id,
    (r) => rowBelongsTo(r, me) && (r.status === "failed" || r.status === "pending"),
    { status: "pending", nextAttemptAt: 0, attention: false, updatedAt: now },
  );
}

/** Explicit, confirmed discard of one of the signed-in user's own unsent rows,
 *  or of a quarantined legacy row of the same store. Never anyone else's. */
export async function discardRow(store: OutboxStore, id: number, me: OutboxIdentity): Promise<boolean> {
  const r = await store.get(id);
  if (!r) return false;
  const own = rowBelongsTo(r, me) && (r.status === "failed" || r.status === "pending");
  const legacy = r.status === "quarantined" && !r.userId && r.tenantId === me.tenantId;
  if (!own && !legacy) return false;
  await store.delete(id);
  return true;
}

/** Explicit "send under my account" for a quarantined legacy row of the same
 *  store. The person taking it over is recorded as the seller. */
export async function adoptLegacyRow(store: OutboxStore, id: number, me: OutboxIdentity, now: number): Promise<boolean> {
  return store.casUpdate(
    id,
    (r) => r.status === "quarantined" && !r.userId && r.tenantId === me.tenantId,
    {
      status: "pending",
      userId: me.userId,
      actor: me.actor,
      quarantineReason: undefined,
      nextAttemptAt: 0,
      attention: false,
      updatedAt: now,
    },
  );
}

// ── what the queue UI may show ─────────────────────────────────────────────

export interface QueueView {
  /** The signed-in user's own rows (full detail). */
  mine: OutboxRow[];
  /** Legacy rows of this store, awaiting an explicit decision. */
  legacy: OutboxRow[];
  /** Unsent rows of other accounts on this browser: a COUNT only — their
   *  content (customers, amounts) is never shown to someone else. */
  otherAccounts: number;
}

export function queueView(rows: OutboxRow[], me: OutboxIdentity | null): QueueView {
  const view: QueueView = { mine: [], legacy: [], otherAccounts: 0 };
  for (const r of rows) {
    if (r.status === "synced") {
      if (me && rowBelongsTo(r, me)) view.mine.push(r);
      continue;
    }
    if (me && rowBelongsTo(r, me)) view.mine.push(r);
    else if (me && r.status === "quarantined" && !r.userId && r.tenantId === me.tenantId) view.legacy.push(r);
    else view.otherAccounts += 1;
  }
  view.mine.sort((a, b) => b.createdAt - a.createdAt);
  view.legacy.sort((a, b) => b.createdAt - a.createdAt);
  return view;
}

// ── cross-tab drain lock ───────────────────────────────────────────────────

export const DRAIN_LOCK_NAME = "storo:outbox-drain";
const LS_LEASE_KEY = "storo:outbox-drain-lease:v1";

interface LockManagerLike {
  request<T>(name: string, opts: { ifAvailable: boolean }, cb: (lock: unknown) => Promise<T>): Promise<T>;
}

interface LockEnv {
  locks?: LockManagerLike | null;
  storage?: { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void } | null;
  now(): number;
  sleep(ms: number): Promise<void>;
  ownerId: string;
}

/**
 * Run `fn` only if no other tab of this origin is draining. Returns null when
 * the lock is busy. Web Locks when available (released automatically if the
 * tab dies); otherwise a localStorage lease that expires after LEASE_MS, with
 * a write-then-confirm step to settle two tabs racing for it. Without either
 * (very old browser / storage blocked) the row-level compare-and-set claims
 * still prevent a double send.
 */
export async function withDrainLock<T>(
  env: LockEnv,
  fn: (renew: () => void) => Promise<T>,
): Promise<T | null> {
  if (env.locks && typeof env.locks.request === "function") {
    return env.locks.request(DRAIN_LOCK_NAME, { ifAvailable: true }, async (lock) => {
      if (!lock) return null;
      return fn(() => undefined);
    });
  }
  const ls = env.storage;
  if (!ls) return fn(() => undefined);
  const read = (): { owner: string; until: number } | null => {
    try {
      const v = JSON.parse(ls.getItem(LS_LEASE_KEY) ?? "null");
      return v && typeof v.owner === "string" && typeof v.until === "number" ? v : null;
    } catch {
      return null;
    }
  };
  const write = () => {
    try {
      ls.setItem(LS_LEASE_KEY, JSON.stringify({ owner: env.ownerId, until: env.now() + LEASE_MS }));
    } catch {
      /* storage full: proceed on row claims alone */
    }
  };
  const held = read();
  if (held && held.owner !== env.ownerId && held.until > env.now()) return null;
  write();
  await env.sleep(50); // let a racing tab's write land, then see who won
  const after = read();
  if (after && after.owner !== env.ownerId) return null;
  try {
    return await fn(write);
  } finally {
    const cur = read();
    if (cur?.owner === env.ownerId) {
      try {
        ls.removeItem(LS_LEASE_KEY);
      } catch {
        /* ignore */
      }
    }
  }
}
