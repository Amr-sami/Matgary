"use client";

import Dexie, { type Table } from "dexie";

// Single IndexedDB database holding everything the POS needs to keep
// working without internet.
//
// Two tables:
//   1. `outbox` — mutations queued while offline (sales, returns, etc.)
//      that the sync engine flushes to the server when connectivity
//      returns. Indexed on `status` so the drainer can pick `pending`
//      rows in order.
//   2. `snapshot` — read-side cache of products + categories for the
//      active branch, refreshed from /api/pos/bootstrap on every online
//      page open. Single row keyed by `branchId` so switching branches
//      shows the right catalog without crossing them.
//
// Versioning: bump in monotonically. Dexie applies upgrades automatically
// without dropping data unless we explicitly tell it to. Keep changes
// additive — schema removals require an explicit upgrade fn.

// The outbox row shape and every rule about it live in outbox-core.ts
// (SEC-07: identity binding, retry classification, leases, quarantine).
import { migrateLegacyRow, type OutboxRow, type OutboxStatus } from "./outbox-core";
export type { OutboxRow, OutboxStatus };

export interface SnapshotRow {
  /** Composite key: `${tenantId}:${branchId}`. One snapshot per branch. */
  key: string;
  tenantId: string;
  branchId: string;
  /** Wall-clock time the snapshot was fetched. */
  fetchedAt: number;
  /** Whatever shape `/api/pos/bootstrap` returns — kept untyped here so
   *  the schema doesn't need to bump on every payload tweak. */
  payload: unknown;
  /** The user the snapshot was loaded for (audit 2026-12, A-5). Rows without
   *  it predate the offline reload and are never shown. Not indexed, so no
   *  Dexie version bump. */
  userId?: string;
}

class MatgaryOfflineDb extends Dexie {
  outbox!: Table<OutboxRow, number>;
  snapshot!: Table<SnapshotRow, string>;

  constructor() {
    super("matgary_offline");
    this.version(1).stores({
      // Indexes: id (auto-pk), status (drainer query), createdAt (FIFO).
      outbox: "++id, status, createdAt, [tenantId+branchId]",
      // Primary key on `key`; secondary on (tenantId, branchId) for cleanup.
      snapshot: "&key, [tenantId+branchId]",
    });
    // v2 (SEC-07): rows are bound to tenant + user + session kind. Rows
    // queued before that carry no user: they are QUARANTINED (never sent
    // automatically, never deleted) and surface in the queue UI for an
    // explicit decision. Stored server responses are dropped (they repeated
    // the customer's details).
    this.version(2)
      .stores({
        outbox: "++id, status, createdAt, [tenantId+branchId], [tenantId+userId]",
        snapshot: "&key, [tenantId+branchId]",
      })
      .upgrade((tx) =>
        tx
          .table("outbox")
          .toCollection()
          .modify((row: OutboxRow) => {
            migrateLegacyRow(row);
          }),
      );
  }
}

// Lazy singleton — Dexie touches `window` so we can't instantiate at
// module load on the server side. Components import via getOfflineDb().
let _db: MatgaryOfflineDb | null = null;
export function getOfflineDb(): MatgaryOfflineDb {
  if (typeof window === "undefined") {
    throw new Error("getOfflineDb() must be called from the browser");
  }
  if (!_db) _db = new MatgaryOfflineDb();
  return _db;
}
