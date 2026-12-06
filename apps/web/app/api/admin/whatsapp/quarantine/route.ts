// GET /api/admin/whatsapp/quarantine?status=quarantined&limit=50
//
// Platform-admin view of wa_webhook_events rows that belong to NO tenant:
// inbound events whose phone_number_id / waba_id matched no connection, and
// events a deleted store left behind before migration 0081 made the FK
// cascade. They hold other businesses' customer phones and message text,
// so this moved here from the tenant API (SEC-01). Gated on it.read — the
// IT dashboard owns integration health; ops admins do not see it.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/admin/permissions";
import {
  listQuarantinedEvents,
  toInspectionRow,
  type ProcessingStatus,
} from "@/lib/whatsapp/webhook-events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STATUSES = new Set<ProcessingStatus | "all">([
  "all",
  "pending",
  "processing",
  "processed",
  "failed",
  "quarantined",
  "dead_letter",
]);

export async function GET(req: NextRequest) {
  const r = await requirePermission("it.read");
  if (!r.ok) return r.response;

  const url = new URL(req.url);
  const status = (url.searchParams.get("status") ?? "quarantined") as ProcessingStatus | "all";
  if (!STATUSES.has(status)) {
    return NextResponse.json({ error: "INVALID_STATUS" }, { status: 400 });
  }
  const limit = Number(url.searchParams.get("limit") ?? "50");
  const rows = await listQuarantinedEvents({ status, limit });
  return NextResponse.json({
    status,
    count: rows.length,
    events: rows.map(toInspectionRow),
  });
}
