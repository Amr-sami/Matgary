import { NextRequest, NextResponse } from "next/server";
import { isTenantSlugTaken } from "@/lib/db";

// Public endpoint: returns whether a slug is currently free or taken.
// Used by the signup form for live availability feedback. Rate-limit later
// if abuse becomes a concern; for now the lookup is cheap and indexed.
export async function GET(req: NextRequest) {
  const handle = (req.nextUrl.searchParams.get("handle") ?? "").trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(handle) || handle.length > 40) {
    return NextResponse.json({ available: false, reason: "invalid" });
  }
  // Cross-tenant existence check: boolean SECURITY DEFINER (0088).
  return NextResponse.json({ available: !(await isTenantSlugTaken(handle)) });
}
