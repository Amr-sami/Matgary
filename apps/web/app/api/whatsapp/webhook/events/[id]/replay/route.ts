// POST /api/whatsapp/webhook/events/[id]/replay
//
// Owner-only. Re-runs tenant resolution on one of the CALLER'S OWN
// quarantined webhook events. Either:
//   - enqueues a quarantine.replay job scoped to the caller's tenant
//     (preferred — worker re-resolves + re-processes), or
//   - runs inline when Redis is off.
//
// SEC-01: this used to accept NULL-tenant rows (any store's unrouted or
// deleted-tenant events) and echoed the tenant id the event resolved to.
// Unassigned events are now replayable only by platform admins
// (POST /api/admin/whatsapp/quarantine/[id]/replay). Here the event must
// already belong to the caller, it is only re-routed back to the caller,
// and every miss — unknown, foreign, unassigned — is the same 404. The
// response never carries a tenant id.
//
// Replay is quarantine-only: re-processing a row that already succeeded is
// a footgun.

import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { withTenant } from "@/lib/db";
import { waWebhookEvents } from "@/lib/db/schema";
import { requireTenantWithBranch } from "@/lib/api/auth-helpers";
import {
  enqueueQuarantineReplay,
  isQueueEnabled,
} from "@/lib/whatsapp/queue";
import { replayQuarantinedEvent } from "@/lib/whatsapp/webhook-processor";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  _req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const auth = await requireTenantWithBranch();
  if (!auth.ok) return auth.response;
  if (auth.ctx.role !== "owner") {
    return NextResponse.json(
      { ok: false, error: "Owner role required" },
      { status: 403 },
    );
  }

  const { id } = await ctx.params;
  if (!id || !UUID_RE.test(id)) {
    return NextResponse.json({ ok: false, error: "Not found" }, { status: 404 });
  }
  const tenantId = auth.ctx.tenantId;

  // Read through RLS AND an explicit tenant filter: a NULL-tenant or
  // foreign row is simply absent.
  const [row] = await withTenant(tenantId, (tx) =>
    tx
      .select({ id: waWebhookEvents.id, processingStatus: waWebhookEvents.processingStatus })
      .from(waWebhookEvents)
      .where(and(eq(waWebhookEvents.id, id), eq(waWebhookEvents.tenantId, tenantId)))
      .limit(1),
  );
  if (!row) {
    return NextResponse.json({ ok: false, error: "Not found" }, { status: 404 });
  }
  if (row.processingStatus !== "quarantined") {
    return NextResponse.json(
      { ok: false, error: `Cannot replay a ${row.processingStatus} event` },
      { status: 400 },
    );
  }

  logger.info({
    event: "wa.webhook.replay.requested",
    eventId: row.id,
    requestedByUserId: auth.ctx.userId,
    requestedByTenantId: tenantId,
  });

  if (isQueueEnabled()) {
    const job = await enqueueQuarantineReplay({ eventId: row.id, requiredTenantId: tenantId });
    return NextResponse.json({
      ok: true,
      mode: "queued",
      jobId: job?.id ?? null,
    });
  }

  const out = await replayQuarantinedEvent(row.id, { requiredTenantId: tenantId });
  if (!out.ok) {
    return NextResponse.json({
      ok: false,
      mode: "inline",
      error:
        out.reason === "not_found"
          ? "Not found"
          : "Still unrouted — no connection of this store matches the event",
    });
  }
  return NextResponse.json({ ok: true, mode: "inline" });
}
