import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/api/auth-helpers";
import {
  createStoreLocation,
  listStoreLocations,
} from "@/lib/repo/attendance";
import { validationErrorResponse } from "@/lib/api/validation";
import { zInt, zText } from "@/lib/validation/schemas";

export async function GET() {
  const r = await requirePermission("manage_team");
  if (!r.ok) return r.response;
  const locations = await listStoreLocations(r.ctx.tenantId);
  return NextResponse.json({ locations });
}

const postSchema = z.object({
  name: zText(80, 1),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  geofenceRadiusM: zInt({ min: 10, max: 2000 }).optional(),
});

export async function POST(req: NextRequest) {
  const r = await requirePermission("manage_team");
  if (!r.ok) return r.response;
  const body = await req.json().catch(() => null);
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return validationErrorResponse(parsed.error, req);
  }
  const location = await createStoreLocation(r.ctx.tenantId, parsed.data);
  return NextResponse.json({ location }, { status: 201 });
}
