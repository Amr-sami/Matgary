"use client";

import { getOfflineDb } from "./db";
import { outboxReplayHeaders } from "@/lib/sale-alerts/origin";
import {
  REQUEST_TIMEOUT_MS,
  adoptLegacyRow,
  discardRow,
  drain,
  identityFromSession,
  queueView,
  retryRow,
  withDrainLock,
  type DrainResult,
  type OutboxIdentity,
  type OutboxRow,
  type OutboxStore,
  type QueueView,
} from "./outbox-core";

// Outbox client — the only sanctioned path for queueing and draining offline
// sales. Components never touch Dexie directly. The rules (who may send what,
// how each server answer is handled, leases, quarantine) are in
// outbox-core.ts; this file binds them to IndexedDB, fetch and the browser.

export type { OutboxIdentity, QueueView, DrainResult };

/** Fired on window whenever the queue may have changed (UI refresh hint). */
export const OUTBOX_CHANGED_EVENT = "storo:outbox-changed";

function notifyChanged(): void {
  try {
    window.dispatchEvent(new Event(OUTBOX_CHANGED_EVENT));
  } catch {
    /* no window (tests) */
  }
}

// ── IndexedDB store ─────────────────────────────────────────────────────────

const dexieStore: OutboxStore = {
  all: () => getOfflineDb().outbox.toArray(),
  get: (id) => getOfflineDb().outbox.get(id),
  add: (row) => getOfflineDb().outbox.add(row),
  async casUpdate(id, pred, patch) {
    const db = getOfflineDb();
    // One readwrite transaction: IndexedDB serialises it against every other
    // tab's transaction on this store, so the check-and-set is atomic.
    return db.transaction("rw", db.outbox, async () => {
      const cur = await db.outbox.get(id);
      if (!cur || !pred(cur)) return false;
      await db.outbox.put({ ...cur, ...patch, id });
      return true;
    });
  },
  async update(id, patch) {
    const db = getOfflineDb();
    await db.transaction("rw", db.outbox, async () => {
      const cur = await db.outbox.get(id);
      if (cur) await db.outbox.put({ ...cur, ...patch, id });
    });
  },
  delete: (id) => getOfflineDb().outbox.delete(id),
};

// ── session identity (trusted: the server's own session endpoint) ──────────

/** Who the server says is signed in on this browser right now. Null when
 *  signed out, offline, or the answer is unusable. */
export async function fetchCurrentIdentity(): Promise<OutboxIdentity | null> {
  try {
    const res = await fetch("/api/auth/session", {
      cache: "no-store",
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    return identityFromSession(await res.json().catch(() => null));
  } catch {
    return null;
  }
}

// Sign-out / account switch in ANY tab bumps the epoch; a running drain
// stops before its next row.
let sessionEpoch = 0;
const EPOCH_CHANNEL = "storo:session";
let channel: BroadcastChannel | null = null;
function ensureChannel(): void {
  if (channel || typeof BroadcastChannel === "undefined") return;
  try {
    channel = new BroadcastChannel(EPOCH_CHANNEL);
    channel.onmessage = () => {
      sessionEpoch += 1;
      notifyChanged();
    };
  } catch {
    channel = null;
  }
}

/** Called by every sign-out / account-switch path. */
export function bumpSessionEpoch(): void {
  sessionEpoch += 1;
  ensureChannel();
  try {
    channel?.postMessage({ type: "session-changed" });
  } catch {
    /* ignore */
  }
}

// ── enqueue ────────────────────────────────────────────────────────────────

export interface EnqueueInput {
  type: "sale";
  /** Fixed for the life of the row; the server dedupes on it. */
  idempotencyKey: string;
  tenantId: string;
  branchId: string;
  /** The session the sale is rung up under (SEC-07). Required. */
  identity: OutboxIdentity;
  payload: unknown;
}

/** Append a row to the outbox in `pending` state. Returns the row id. */
export async function enqueue(input: EnqueueInput): Promise<number> {
  if (input.identity.tenantId !== input.tenantId) {
    throw new Error("OUTBOX_IDENTITY_MISMATCH");
  }
  const now = Date.now();
  const id = await dexieStore.add({
    type: input.type,
    idempotencyKey: input.idempotencyKey,
    tenantId: input.tenantId,
    branchId: input.branchId,
    userId: input.identity.userId,
    actor: input.identity.actor,
    payload: input.payload,
    status: "pending",
    attempts: 0,
    createdAt: now,
    updatedAt: now,
  });
  notifyChanged();
  return id;
}

// ── drain ──────────────────────────────────────────────────────────────────

const OWNER_ID =
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `tab-${Date.now()}-${Math.random().toString(36).slice(2)}`;

function endpointFor(type: OutboxRow["type"]): string {
  switch (type) {
    case "sale":
      return "/api/sales/cart";
  }
}

async function sendRow(row: OutboxRow): Promise<{ status: number; body: unknown; retryAfter: string | null }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(endpointFor(row.type), {
      method: "POST",
      cache: "no-store",
      credentials: "same-origin",
      signal: ctrl.signal,
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": row.idempotencyKey,
        // The store the sale was rung up at; the route refuses a mismatch.
        "X-Outbox-Branch": row.branchId,
        // Who rang it up. The drain only sends a row under its own user, so
        // this always equals the session user; a server that checks it can
        // refuse a mismatch outright (defence in depth, SEC-07).
        "X-Outbox-User": row.userId ?? "",
        // Doc 16 §1-2: a sync, not a live sale.
        ...outboxReplayHeaders(),
      },
      body: JSON.stringify(row.payload),
    });
    const body = await res.json().catch(() => null);
    return { status: res.status, body, retryAfter: res.headers.get("Retry-After") };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Send the signed-in user's due rows. Safe to call from anywhere, any number
 * of times: only one tab drains at a time and every row claim is atomic.
 * Returns null when another tab holds the drain lock.
 */
export async function drainOutbox(): Promise<DrainResult | null> {
  if (typeof window === "undefined") return null;
  ensureChannel();
  const nav = navigator as Navigator & { locks?: unknown };
  let storage: Storage | null = null;
  try {
    storage = window.localStorage;
  } catch {
    storage = null;
  }
  try {
    const result = await withDrainLock(
      {
        locks: (nav.locks as Parameters<typeof withDrainLock>[0]["locks"]) ?? null,
        storage,
        now: () => Date.now(),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        ownerId: OWNER_ID,
      },
      (renew) =>
        drain({
          store: dexieStore,
          currentIdentity: fetchCurrentIdentity,
          send: sendRow,
          now: () => Date.now(),
          sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
          isOnline: () => navigator.onLine,
          sessionEpoch: () => sessionEpoch,
          heartbeat: renew,
        }),
    );
    return result;
  } finally {
    notifyChanged();
  }
}

// ── queue view + user actions ──────────────────────────────────────────────

/** What the queue UI may show to `me` (null = signed out / unknown: only the
 *  count of rows waiting for some account). */
export async function readQueue(me: OutboxIdentity | null): Promise<QueueView> {
  return queueView(await dexieStore.all(), me);
}

/** Retry one of the CURRENT server-side user's own rows. */
export async function retry(id: number): Promise<boolean> {
  const me = await fetchCurrentIdentity();
  if (!me) return false;
  const ok = await retryRow(dexieStore, id, me, Date.now());
  notifyChanged();
  if (ok) void drainOutbox();
  return ok;
}

/** Discard (after the UI's confirmation) one of the current user's own unsent
 *  rows, or a quarantined legacy row of the same store. */
export async function discard(id: number): Promise<boolean> {
  const me = await fetchCurrentIdentity();
  if (!me) return false;
  const ok = await discardRow(dexieStore, id, me);
  notifyChanged();
  return ok;
}

/** Take over a quarantined legacy row ("send under my account"). */
export async function adoptLegacy(id: number): Promise<boolean> {
  const me = await fetchCurrentIdentity();
  if (!me) return false;
  const ok = await adoptLegacyRow(dexieStore, id, me, Date.now());
  notifyChanged();
  if (ok) void drainOutbox();
  return ok;
}

/** Sign-out retention: synced rows have nothing left to do; delete them now.
 *  Unsent rows stay, bound to the account that rang them up. */
export async function purgeSyncedRows(): Promise<void> {
  try {
    const db = getOfflineDb();
    await db.outbox.where("status").equals("synced").delete();
  } catch {
    /* IndexedDB unavailable */
  }
}

/** Unsent rows of a given identity (the sign-out warning). */
export async function unsentCountFor(me: OutboxIdentity): Promise<number> {
  try {
    const v = queueView(await dexieStore.all(), me);
    return v.mine.filter((r) => r.status !== "synced").length;
  } catch {
    return 0;
  }
}
