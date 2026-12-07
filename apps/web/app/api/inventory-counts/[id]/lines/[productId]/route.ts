// PUT    /api/inventory-counts/[id]/lines/[productId]
// DELETE /api/inventory-counts/[id]/lines/[productId]
//
// PUT body: { countedQty: number, source?: 'scan'|'manual', force?: boolean }
// - `countedQty` is the shared integer rule (a JSON number or a numeric
//   string, Arabic digits folded). `source` defaults to 'manual' so an older
//   app build that omits it is still accepted; unknown keys are ignored.
// - Every refusal carries `detail`: a localised sentence the app shows as-is
//   (installed builds already print a 4xx `detail` instead of their generic
//   "could not save" line — field report 2026-12).
// - If the line exists: update counted_qty + counted_at (server-set, always).
// - If the product is not in the frozen scope: 409 OUT_OF_SCOPE with
//   `{productId, currentQty}` so the client can prompt "Add anyway?"; the
//   client then re-PUTs with `force=true` which creates an `added_mid_count`
//   line with its own baseline captured at add-time.
//
// Tenant isolation: both helpers run inside `withTenant` and the count_id
// is matched by (tenant_id, id) — no cross-tenant access possible.

import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/api/auth-helpers";
import {
  deleteLine,
  InventoryCountConflictError,
  upsertLine,
} from "@/lib/repo/inventory-counts";
import { localeOf, validationErrorResponse } from "@/lib/api/validation";
import { dictionaries, lookup } from "@matgary/i18n";
import { logger } from "@/lib/logger";
import { zInt } from "@/lib/validation/schemas";

const putSchema = z.object({
  countedQty: zInt({ max: 1_000_000 }),
  source: z.enum(["scan", "manual"]).optional().default("manual"),
  force: z.boolean().optional(),
});

/** Localised sentence for a count conflict code (app.inventoryCount.errors). */
function conflictDetail(req: NextRequest, code: string, details?: Record<string, unknown>): string | undefined {
  const key = code === "COUNT_NOT_FOUND" && details?.reason === "product_missing" ? "PRODUCT_NOT_FOUND" : code;
  const path = `app.inventoryCount.errors.${key}`;
  const msg = lookup(dictionaries[localeOf(req)], path);
  return msg === path ? undefined : msg;
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; productId: string }> },
) {
  const r = await requirePermission("manage_inventory_counts");
  if (!r.ok) return r.response;
  const { id, productId } = await params;
  const body = await req.json().catch(() => null);
  const parsed = putSchema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  try {
    const line = await upsertLine(r.ctx.tenantId, id, productId, {
      countedQty: parsed.data.countedQty,
      source: parsed.data.source,
      countedByUserId: r.ctx.userId,
      force: parsed.data.force,
    });
    return NextResponse.json({ line });
  } catch (err) {
    if (err instanceof InventoryCountConflictError) {
      const map: Record<string, number> = {
        COUNT_NOT_FOUND: 404,
        INVALID_STATUS: 409,
        OUT_OF_SCOPE: 409,
        ALREADY_CONFIRMED: 409,
        COUNT_HAS_INVALID_LINES: 409,
      };
      const status = map[err.code] ?? 409;
      if (err.code !== "OUT_OF_SCOPE") {
        // OUT_OF_SCOPE is the normal "add anyway?" prompt; the rest are the
        // refusals a shopkeeper only sees as an error line.
        logger.warn({
          event: "inventory_count.line_save_refused",
          tenantId: r.ctx.tenantId,
          countId: id,
          code: err.code,
          status,
        });
      }
      const detail = conflictDetail(req, err.code, err.details as Record<string, unknown> | undefined);
      return NextResponse.json(
        {
          error: err.code,
          ...(detail ? { detail } : {}),
          ...(err.details ? { details: err.details } : {}),
        },
        { status },
      );
    }
    throw err;
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; productId: string }> },
) {
  const r = await requirePermission("manage_inventory_counts");
  if (!r.ok) return r.response;
  const { id, productId } = await params;
  try {
    await deleteLine(r.ctx.tenantId, id, productId);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof InventoryCountConflictError) {
      const detail = conflictDetail(req, err.code);
      return NextResponse.json(
        { error: err.code, ...(detail ? { detail } : {}) },
        { status: err.code === "COUNT_NOT_FOUND" ? 404 : 409 },
      );
    }
    throw err;
  }
}
