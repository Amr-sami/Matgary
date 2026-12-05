// /api/admin/it/renewals — manual renewal tracker on the IT dashboard.
//   GET   list (it.read)
//   POST  add  (it.manage) — audited as it.renewal.create

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/admin/permissions";
import { logAuditEvent } from "@/lib/admin/audit";
import { getAdminDb } from "@/lib/admin/db";
import { itRenewals } from "@/lib/db/schema";
import { listRenewals } from "@/lib/admin/it-overview";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const renewalSchema = z.object({
  name: z.string().trim().min(1).max(120),
  category: z.enum(["store", "domain", "server", "api", "other"]).default("other"),
  renewsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  cost: z.string().trim().max(60).nullish(),
  notes: z.string().trim().max(500).nullish(),
});

export async function GET() {
  const r = await requirePermission("it.read");
  if (!r.ok) return r.response;
  return NextResponse.json({ renewals: await listRenewals() });
}

export async function POST(req: NextRequest) {
  const r = await requirePermission("it.manage");
  if (!r.ok) return r.response;
  const parsed = renewalSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "INVALID" }, { status: 400 });
  const v = parsed.data;
  const [row] = await getAdminDb()
    .insert(itRenewals)
    .values({
      name: v.name,
      category: v.category,
      renewsOn: v.renewsOn,
      cost: v.cost || null,
      notes: v.notes || null,
      createdByAdminId: r.session.adminId,
    })
    .returning({ id: itRenewals.id });
  await logAuditEvent({
    adminId: r.session.adminId,
    action: "it.renewal.create",
    targetKind: "it_renewal",
    targetId: row!.id,
    after: v,
  });
  return NextResponse.json({ id: row!.id }, { status: 201 });
}
