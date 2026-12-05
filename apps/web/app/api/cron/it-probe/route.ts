// Cron: IT dashboard probes (lib/it/probes). Every 5 minutes from the cron
// container. Records latency + up/down for db, redis, the public site, the
// AI key, SMTP login, Expo push and the Meta Graph API.

import { NextRequest, NextResponse } from "next/server";
import { guardCronRequest } from "@/lib/cron/auth";
import { runProbes } from "@/lib/it/probes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const blocked = await guardCronRequest(req, { bucket: "cron.it_probe", limit: 30 });
  if (blocked) return blocked;
  const results = await runProbes();
  return NextResponse.json({ ok: true, results });
}
