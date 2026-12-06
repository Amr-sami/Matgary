// POST /api/admin/whatsapp/quarantine/[id]/replay
//
// Platform-admin replay of an unassigned (NULL-tenant) quarantined webhook
// event: re-run tenant resolution and, when a connection now matches,
// route + process it. it.manage, audited. Tenants replay only their own
// events (POST /api/whatsapp/webhook/events/[id]/replay).

import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/admin/permissions";
import { logAuditEvent } from "@/lib/admin/audit";
import { replayQuarantinedEvent } from "@/lib/whatsapp/webhook-processor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  _req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const r = await requirePermission("it.manage");
  if (!r.ok) return r.response;
  const { id } = await ctx.params;
  if (!id || !UUID_RE.test(id)) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }

  const out = await replayQuarantinedEvent(id);
  await logAuditEvent({
    adminId: r.session.adminId,
    action: "it.wa_quarantine.replay",
    targetKind: "wa_webhook_event",
    targetId: id,
    after: out.ok ? { routedToTenantId: out.tenantId } : { result: out.reason },
  });
  if (!out.ok) {
    const status = out.reason === "not_found" ? 404 : out.reason === "not_quarantined" ? 409 : 200;
    return NextResponse.json({ ok: false, reason: out.reason }, { status });
  }
  return NextResponse.json({ ok: true, tenantId: out.tenantId, branchId: out.branchId });
}
