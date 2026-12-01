import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireTenant } from "@/lib/api/auth-helpers";
import {
  listNotificationsForUser,
  unreadNotificationCount,
} from "@/lib/repo/notifications";

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 50;

// GET /api/notifications[?cursor=<id>&limit=<n>]
//
// No params → the newest 30 rows (what the bell and the SSE snapshot show).
// `cursor` is the `nextCursor` of the previous page (the id of its last row);
// `nextCursor` is null when there is nothing older. The inbox pages
// (web /notifications, mobile notification centre) walk it.
export async function GET(req: NextRequest) {
  const r = await requireTenant();
  if (!r.ok) return r.response;

  const sp = req.nextUrl.searchParams;
  const rawCursor = sp.get("cursor");
  const cursor = rawCursor ? z.string().uuid().safeParse(rawCursor) : null;
  if (cursor && !cursor.success) {
    return NextResponse.json({ error: "INVALID_CURSOR" }, { status: 400 });
  }
  const rawLimit = Number(sp.get("limit"));
  const limit =
    Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(MAX_LIMIT, Math.floor(rawLimit))
      : DEFAULT_LIMIT;

  const [rows, unread] = await Promise.all([
    listNotificationsForUser(
      r.ctx.tenantId,
      r.ctx.userId,
      limit + 1,
      cursor?.success ? cursor.data : null,
    ),
    unreadNotificationCount(r.ctx.tenantId, r.ctx.userId),
  ]);
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  return NextResponse.json({
    data: items,
    unread,
    nextCursor: hasMore ? items[items.length - 1].id : null,
  });
}
