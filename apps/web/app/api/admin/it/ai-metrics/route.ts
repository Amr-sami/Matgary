import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/admin/permissions";
import { metrics } from "@/lib/ai/telemetry";

/**
 * F8 AI metrics snapshot — platform IT only (SEC-28 / A1-09).
 *
 * The counters are PROCESS-WIDE (every tenant's AI traffic, error rates and
 * latency), so they moved from the tenant API (/api/ai/metrics, any
 * use_ai_agent holder) to the platform-admin IT surface.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const r = await requirePermission("it.read");
  if (!r.ok) return r.response;
  return NextResponse.json({ ...metrics.snapshot(), emittedAt: new Date().toISOString() });
}
