// POST /api/inventory-counts
//   Body: { scope: { kind: 'all'|'category'|'brand', value: string|null } }
//   Returns: { id, scopeProductCount }
//
// GET /api/inventory-counts?status=active|draft|in_progress|review|completed|cancelled
//   Returns: { data: Array<{ count, summary, createdByName }> }
//   (`createdByName` is additive — the web list shows who started each count.)
//
// Permission: manage_inventory_counts (write), view_inventory_counts (read).

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { sql } from "drizzle-orm";
import { withTenant } from "@/lib/db";
import { requirePermission } from "@/lib/api/auth-helpers";
import { logActivity } from "@/lib/repo/activity";
import {
  createCount,
  listCounts,
  type CountScope,
  type CountStatus,
} from "@/lib/repo/inventory-counts";
import { validationErrorResponse } from "@/lib/api/validation";
import { zText } from "@/lib/validation/schemas";

const createSchema = z.object({
  scope: z.object({
    kind: z.enum(["all", "category", "brand"]),
    value: zText(120).nullable().optional(), // category id / brand name; bounded
  }),
});

export async function POST(req: NextRequest) {
  const r = await requirePermission("manage_inventory_counts");
  if (!r.ok) return r.response;
  const body = await req.json().catch(() => null);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  const scope: CountScope = {
    kind: parsed.data.scope.kind,
    value: parsed.data.scope.value ?? null,
  };
  if ((scope.kind === "category" || scope.kind === "brand") && !scope.value) {
    return NextResponse.json({ error: "SCOPE_VALUE_REQUIRED" }, { status: 400 });
  }

  const result = await createCount(r.ctx.tenantId, {
    scope,
    createdByUserId: r.ctx.userId,
  });

  logActivity({
    tenantId: r.ctx.tenantId,
    actorUserId: r.ctx.userId,
    action: "inventory_count.create",
    category: "product",
    entityType: "inventory_count",
    entityId: result.countId,
    metadata: { scope, scopeProductCount: result.scopeProductCount },
  });

  return NextResponse.json(result, { status: 201 });
}

export async function GET(req: NextRequest) {
  const r = await requirePermission("view_inventory_counts");
  if (!r.ok) return r.response;
  const status = req.nextUrl.searchParams.get("status") as CountStatus | "active" | null;
  const rows = await listCounts(r.ctx.tenantId, status ? { status } : {});

  // Resolve creator names in one query (bounded by the list limit).
  const userIds = [...new Set(rows.map((x) => x.count.createdByUserId).filter(Boolean))];
  let names = new Map<string, string>();
  if (userIds.length > 0) {
    type UserPick = { id: string; name: string | null; email: string };
    const users = (await withTenant(r.ctx.tenantId, (tx) =>
      tx.execute(sql`
        SELECT id::text AS id, name, email FROM users WHERE id IN (${sql.join(
          userIds.map((u) => sql`${u}::uuid`),
          sql`, `,
        )})
      `),
    )) as unknown as UserPick[];
    names = new Map(users.map((u) => [u.id, (u.name ?? "").trim() || u.email]));
  }

  const data = rows.map((x) => ({
    ...x,
    createdByName: names.get(x.count.createdByUserId) ?? null,
  }));
  return NextResponse.json({ data });
}
