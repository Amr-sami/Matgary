import { domainErrorBody, isDomainError } from "@/lib/errors";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import {
  requireTenant,
  requireTenantWithBranch,
} from "@/lib/api/auth-helpers";
import { requirePermissionWithBranch } from "@/lib/api/auth-helpers";
import { resolveBranchFilter } from "@/lib/api/branch-context";
import { addProduct, listProducts } from "@/lib/repo/catalog";
import { logActivity } from "@/lib/repo/activity";
import { fanoutEvent } from "@/lib/notifications/dispatch";
import { checkTenantRateLimit } from "@/lib/api/tenant-rate-limit";
import { jsonWithEtag } from "@/lib/api/etag";
import { seesCost, stripCost } from "@/lib/finance/visibility";
import { validationErrorResponse } from "@/lib/api/validation";
import { zInt, zMoney, zText } from "@/lib/validation/schemas";
import { fieldErrorResponse } from "@/lib/api/validation-response";

export async function GET(req: NextRequest) {
  const r = await requireTenant();
  if (!r.ok) return r.response;

  const filter = await resolveBranchFilter(
    r.ctx,
    req.nextUrl.searchParams.get("branchId"),
  );
  if (!filter.ok) {
    return NextResponse.json({ error: filter.error }, { status: filter.status });
  }

  const all = await listProducts(r.ctx.tenantId, filter.branchId);
  // SEC-09: costPrice only for view_cost holders (owner implicit).
  const data = seesCost(r.ctx) ? all : stripCost(all);
  // Intentionally NOT cached: product.quantity decrements on every sale
  // so any browser-side cache would show stale stock numbers across the
  // app within seconds of a sale being recorded. The ETag only lets a
  // client that already holds these exact bytes skip the download (304).
  return jsonWithEtag(req, { data, branchId: filter.branchId });
}

const createSchema = z.object({
  name: zText(200, 1),
  categoryId: z.string().uuid(),
  brand: zText(80).optional(),
  quantity: zInt(),
  price: zMoney(),
  costPrice: zMoney().optional(),
  lowStockThreshold: zInt().default(3),
  sku: zText(80).optional(),
  tags: z.array(zText(40)).optional(),
  supplier: zText(120).optional(),
  supplierId: z.string().uuid().nullable().optional(),
  location: zText(120).optional(),
  /** Relative URL minted by POST /api/uploads/product-image. */
  imageUrl: zText(500).regex(/^\/api\/uploads\/product-image\/[A-Za-z0-9\-]+\/products\/[A-Za-z0-9\-]+\.(jpg|png|webp)$/).nullable().optional(),
  attributeValueIds: z.array(z.string().uuid()).optional(),
});

export async function POST(req: NextRequest) {
  const r = await requirePermissionWithBranch("manage_inventory");
  if (!r.ok) return r.response;
  const rl = await checkTenantRateLimit(r.ctx.tenantId, "write.default");
  if (!rl.ok) return rl.response;
  const body = await req.json().catch(() => null);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  if (
    parsed.data.imageUrl &&
    !parsed.data.imageUrl.startsWith(`/api/uploads/product-image/${r.ctx.tenantId}/products/`)
  ) {
    // Shape is checked by zod; the tenant segment must be the caller's own.
    return fieldErrorResponse([{ path: "imageUrl", code: "INVALID_VALUE" }], req);
  }
  // Multi-store: the product is born at the active branch and stays there.
  let id: string;
  try {
    ({ id } = await addProduct(r.ctx.tenantId, r.ctx.branchId, parsed.data));
  } catch (err) {
    // SEC-28: a foreign categoryId / supplierId → 400.
    if (isDomainError(err)) return NextResponse.json(domainErrorBody(err), { status: err.httpStatus });
    throw err;
  }
  logActivity({
    tenantId: r.ctx.tenantId,
    actorUserId: r.ctx.userId,
    action: "product.create",
    category: "product",
    entityType: "product",
    entityId: id,
    entityLabel: parsed.data.name,
    branchId: r.ctx.branchId,
    metadata: { quantity: parsed.data.quantity, price: parsed.data.price },
  });
  void fanoutEvent(r.ctx.tenantId, r.ctx.branchId, "product.added", {
    productId: id,
    productName: parsed.data.name,
    actorUserId: r.ctx.userId,
    link: `/inventory/${id}`,
  });
  return NextResponse.json({ id }, { status: 201 });
}
