import { NextResponse } from "next/server";

/**
 * Retired tenant endpoint (SEC-28 / A1-09): the AI telemetry counters are
 * process-wide, i.e. cross-tenant, so tenants no longer see them. Platform
 * IT reads them at /api/admin/it/ai-metrics.
 */
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
}
