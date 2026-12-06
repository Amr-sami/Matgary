// SEC-20 — bind an AI import confirmation to the exact rows the user saw.
//
// preview_import puts `rowsHash` (sha256 over the canonical JSON of every
// staged row) into the F5 pending params, so the existing HMAC covers it.
// executeImport recomputes the hash over the rows it is about to write and
// refuses on any difference (IMPORT_CHANGED). Any edit after the preview
// (update-row, apply_import_correction) therefore needs a NEW preview — and
// a new confirmation — before anything executes.
//
// Single execution: the session moves `awaiting_confirmation → importing` in
// ONE conditional UPDATE (claimImportSession). A second token for the same
// session, a replayed token, or a confirm after an edit (which resets the
// status) finds no row to claim and is refused (IMPORT_NOT_CONFIRMABLE).

import { createHash } from "node:crypto";

import { and, eq } from "drizzle-orm";

import { withTenant } from "@/lib/db";
import { aiImportSessions } from "@/lib/db/schema";

import { canonicalJson } from "../write/pending";

import type { ProcessedRow } from "./adapters/types";

/** Session statuses in which the rows are final and must not change. */
export const CLOSED_IMPORT_STATUSES: ReadonlySet<string> = new Set([
  "importing",
  "completed",
  "partially_completed",
  "failed",
]);

/** Every field that decides what executeRow writes, per row, in row order. */
export function importRowsHash(
  rows: ReadonlyArray<Pick<ProcessedRow, "rowIndex" | "status" | "action" | "normalised" | "resolution">>,
): string {
  const canon = [...rows]
    .sort((a, b) => a.rowIndex - b.rowIndex)
    .map((r) => ({
      rowIndex: r.rowIndex,
      status: r.status,
      action: r.action,
      normalised: r.normalised,
      resolution: r.resolution,
    }));
  return createHash("sha256").update(canonicalJson(canon)).digest("hex");
}

/**
 * Atomically claim a previewed session for execution. Returns false when the
 * session is not in `awaiting_confirmation` (already executing / executed,
 * edited after the preview, or never previewed).
 */
export async function claimImportSession(opts: {
  tenantId: string;
  sessionId: string;
  userId: string;
}): Promise<boolean> {
  const rows = await withTenant(opts.tenantId, (tx) =>
    tx
      .update(aiImportSessions)
      .set({ status: "importing", updatedAt: new Date() })
      .where(
        and(
          eq(aiImportSessions.id, opts.sessionId),
          eq(aiImportSessions.tenantId, opts.tenantId),
          eq(aiImportSessions.userId, opts.userId),
          eq(aiImportSessions.status, "awaiting_confirmation"),
        ),
      )
      .returning({ id: aiImportSessions.id }),
  );
  return rows.length === 1;
}
