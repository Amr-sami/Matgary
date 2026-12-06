// GET /api/whatsapp/webhook/events?status=failed&limit=50
//
// Inspection endpoint over the CALLER'S OWN wa_webhook_events. Owner-only.
//
// SEC-01: the old `scope=quarantine` listed every NULL-tenant row — inbound
// messages from other stores whose connection did not resolve, and every
// event of a deleted store — to any owner. Unrouted rows belong to no
// tenant, so no tenant may read them: the quarantine is platform-admin only
// (GET /api/admin/whatsapp/quarantine). `scope=quarantine` is refused here.

import { NextResponse, type NextRequest } from "next/server";
import { requireTenantWithBranch } from "@/lib/api/auth-helpers";
import {
  listTenantEvents,
  toInspectionRow,
  type ProcessingStatus,
} from "@/lib/whatsapp/webhook-events";

export const runtime = "nodejs";

const ALLOWED_STATUSES: Array<ProcessingStatus | "all"> = [
  "all",
  "pending",
  "processing",
  "processed",
  "failed",
  "quarantined",
  "dead_letter",
];

export async function GET(req: NextRequest) {
  const auth = await requireTenantWithBranch();
  if (!auth.ok) return auth.response;
  if (auth.ctx.role !== "owner") {
    return NextResponse.json(
      { ok: false, error: "Owner role required" },
      { status: 403 },
    );
  }

  const url = new URL(req.url);
  const statusRaw = url.searchParams.get("status") ?? "all";
  const scope = url.searchParams.get("scope") ?? "tenant";
  const limit = Number(url.searchParams.get("limit") ?? "50");

  if (
    !ALLOWED_STATUSES.includes(statusRaw as ProcessingStatus | "all") &&
    statusRaw !== "all"
  ) {
    return NextResponse.json(
      { ok: false, error: `Invalid status. Expected one of: ${ALLOWED_STATUSES.join(", ")}` },
      { status: 400 },
    );
  }
  if (scope === "quarantine") {
    return NextResponse.json(
      { ok: false, error: "The quarantine is visible to platform admins only" },
      { status: 403 },
    );
  }
  if (scope !== "tenant") {
    return NextResponse.json(
      { ok: false, error: "scope must be 'tenant'" },
      { status: 400 },
    );
  }

  const rows = await listTenantEvents({
    tenantId: auth.ctx.tenantId,
    status: statusRaw as ProcessingStatus | "all",
    limit: Number.isFinite(limit) ? limit : 50,
  });

  return NextResponse.json({
    ok: true,
    scope,
    status: statusRaw,
    count: rows.length,
    events: rows.map(toInspectionRow),
  });
}
