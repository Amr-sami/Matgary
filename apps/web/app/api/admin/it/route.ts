// GET /api/admin/it — the IT dashboard payload (lib/it/overview).
// super_admin + it_admin (permission it.read). ?refresh=1 re-checks the
// certificate and domain expiry instead of using the 6 h cache.

import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/admin/permissions";
import { getExpiryInfo } from "@/lib/it/integrations";
import { getPlayStats } from "@/lib/it/play-stats";
import { getItOverview } from "@/lib/admin/it-overview";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const r = await requirePermission("it.read");
  if (!r.ok) return r.response;
  if (req.nextUrl.searchParams.get("refresh") === "1") await Promise.all([getExpiryInfo(true), getPlayStats(true)]);
  const data = await getItOverview();
  return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
}
