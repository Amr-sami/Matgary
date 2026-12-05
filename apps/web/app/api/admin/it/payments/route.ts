// GET /api/admin/it/payments — money on the IT dashboard (lib/admin/it-business).
// Revenue is financial data, so super_admin only — an it_admin gets 404.

import { NextResponse } from "next/server";
import { requireSuperAdmin } from "@/lib/admin/permissions";
import { getPayments } from "@/lib/admin/it-business";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const r = await requireSuperAdmin();
  if (!r.ok) return r.response;
  return NextResponse.json(await getPayments(), { headers: { "Cache-Control": "no-store" } });
}
