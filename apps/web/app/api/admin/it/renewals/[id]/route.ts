// /api/admin/it/renewals/:id — PATCH (edit) and DELETE, both it.manage and audited.

import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { requirePermission } from "@/lib/admin/permissions";
import { logAuditEvent } from "@/lib/admin/audit";
import { getAdminDb } from "@/lib/admin/db";
import { itRenewals } from "@/lib/db/schema";
import { renewalSchema } from "../route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f-]{36}$/i;

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const r = await requirePermission("it.manage");
  if (!r.ok) return r.response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  const parsed = renewalSchema.partial().safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "INVALID" }, { status: 400 });
  const v = parsed.data;
  const db = getAdminDb();
  const [before] = await db.select().from(itRenewals).where(eq(itRenewals.id, id)).limit(1);
  if (!before) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  await db
    .update(itRenewals)
    .set({
      ...(v.name !== undefined ? { name: v.name } : {}),
      ...(v.category !== undefined ? { category: v.category } : {}),
      ...(v.renewsOn !== undefined ? { renewsOn: v.renewsOn } : {}),
      ...(v.cost !== undefined ? { cost: v.cost || null } : {}),
      ...(v.notes !== undefined ? { notes: v.notes || null } : {}),
      updatedAt: new Date(),
    })
    .where(eq(itRenewals.id, id));
  await logAuditEvent({
    adminId: r.session.adminId,
    action: "it.renewal.update",
    targetKind: "it_renewal",
    targetId: id,
    before: { name: before.name, renewsOn: String(before.renewsOn), cost: before.cost },
    after: v,
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const r = await requirePermission("it.manage");
  if (!r.ok) return r.response;
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  const db = getAdminDb();
  const [before] = await db.select().from(itRenewals).where(eq(itRenewals.id, id)).limit(1);
  if (!before) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  await db.delete(itRenewals).where(eq(itRenewals.id, id));
  await logAuditEvent({
    adminId: r.session.adminId,
    action: "it.renewal.delete",
    targetKind: "it_renewal",
    targetId: id,
    before: { name: before.name, renewsOn: String(before.renewsOn) },
  });
  return NextResponse.json({ ok: true });
}
