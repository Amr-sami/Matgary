import { NextRequest, NextResponse } from "next/server";
import { stat, readFile } from "node:fs/promises";
import { mimeFromPath, resolveTenantUpload } from "@/lib/uploads";
import { requireTenant } from "@/lib/api/auth-helpers";

/**
 * Serves a product photo to a signed-in member of the owning tenant
 * (SEC-28 / A2-12). The earlier "capability URL" design was never really
 * public: middleware already refused cookie-less, bearer-less requests, but
 * let ANY `Authorization: Bearer <anything>` through, and the route itself
 * checked nothing — so a stranger with a tenant id + image UUID could read
 * it. Now: requireTenant() (web session cookie or mobile bearer), and the
 * tenant in the path must be the caller's tenant (404 otherwise, no oracle).
 * Receipts / PDFs never fetch this URL (logos are inlined as data URIs).
 * Only the `<tenant>/products/<uuid>.<ext>` shape is served, so an employee
 * photo (stored at `<tenant>/<uuid>.<ext>`) can never be reached through here.
 */
const SHAPE = /^[A-Za-z0-9-]+\/products\/[A-Za-z0-9-]+\.(jpg|png|webp)$/;

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
) {
  const r = await requireTenant();
  if (!r.ok) return r.response;
  const { path } = await params;
  const relativePath = (path ?? []).join("/");
  if (!SHAPE.test(relativePath)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const tenantId = path[0];
  if (tenantId !== r.ctx.tenantId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const absolute = resolveTenantUpload(tenantId, relativePath);
  if (!absolute) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  try {
    await stat(absolute);
  } catch {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const data = await readFile(absolute);
  return new NextResponse(data, {
    status: 200,
    headers: {
      "Content-Type": mimeFromPath(relativePath),
      // Filenames are immutable UUIDs — a replaced photo gets a new URL.
      "Cache-Control": "private, max-age=31536000, immutable",
    },
  });
}
