import { NextResponse } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";

import { withTenant } from "@/lib/db";
import { authDevices, pushTokens } from "@/lib/db/schema";
import { requireTenant } from "@/lib/api/auth-helpers";
import { EXPO_TOKEN_RE } from "@/lib/push/expo-push";
import { registerPushToken } from "@/lib/push/register";
import { zText } from "@/lib/validation/schemas";
import { legacyCodeValidationResponse } from "@/lib/api/validation-response";

// Expo push token registry (doc 06 §8.3, §8.5).
//
// POST   — register (or refresh) the caller's token. Idempotent: the same
//          token twice just bumps `last_seen_at`. If the token already exists
//          under ANOTHER user (shared tablet, staff signed out, owner signed
//          in) the row is re-owned by the caller only from the SAME install
//          and only once the previous holder no longer uses it there (signed
//          out: token disabled or no live device session on that install —
//          L-A3, migration 0086). The write lives in lib/push/register.ts.
// DELETE — stop sending to one token. Idempotent and blind: unknown token,
//          already-disabled token and a real disable all return 200.
//
// Both require a live bearer — a token registered pre-auth belongs to no one.
// Contract is shared with the mobile app: do not change the shapes.

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const registerSchema = z.object({
  token: z.string().max(200).regex(EXPO_TOKEN_RE, "Not an Expo push token"),
  platform: z.enum(["ios", "android"]),
  deviceName: zText(120, 1).optional(),
});

const deleteSchema = z.object({
  token: z.string().max(200).regex(EXPO_TOKEN_RE, "Not an Expo push token"),
});

export async function POST(req: Request) {
  const auth = await requireTenant();
  if (!auth.ok) return auth.response;

  const parsed = registerSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    // `issues` (zod's English text per field) is replaced by the shared
    // message + fields contract; the INVALID_BODY code stays.
    return legacyCodeValidationResponse("INVALID_BODY", parsed.error, req);
  }
  const { tenantId, userId } = auth.ctx;
  // SEC-28 — the install this caller signed in from, read from ITS OWN live
  // auth_devices row (the access token's `did`), never from the body.
  let installId: string | null = null;
  if (auth.ctx.deviceId) {
    const [d] = await withTenant(tenantId, (tx) =>
      tx
        .select({ installId: authDevices.installId })
        .from(authDevices)
        .where(
          and(
            eq(authDevices.id, auth.ctx.deviceId!),
            eq(authDevices.userId, userId),
            isNull(authDevices.revokedAt),
          ),
        )
        .limit(1),
    );
    installId = d?.installId ?? null;
  }
  const { outcome } = await registerPushToken(tenantId, userId, { ...parsed.data, installId });
  if (outcome === "refused") {
    // Held by another account on a different install. Not an error the app
    // can fix; it simply does not get this token's pushes.
    return NextResponse.json({ error: "TOKEN_OWNED_ELSEWHERE" }, { status: 409 });
  }
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request) {
  const auth = await requireTenant();
  if (!auth.ok) return auth.response;

  const parsed = deleteSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "INVALID_BODY" }, { status: 400 });
  }
  const { tenantId, userId } = auth.ctx;

  // Scoped to the caller: you can only silence a token you own.
  await withTenant(tenantId, async (tx) => {
    await tx
      .update(pushTokens)
      .set({ disabledAt: new Date() })
      .where(
        and(
          eq(pushTokens.tenantId, tenantId),
          eq(pushTokens.userId, userId),
          eq(pushTokens.expoToken, parsed.data.token),
          isNull(pushTokens.disabledAt),
        ),
      );
  });

  return NextResponse.json({ ok: true });
}
