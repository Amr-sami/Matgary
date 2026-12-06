// Token registration — the write half of POST /api/v1/devices/push-token,
// kept out of the route so the cross-tenant re-own path has a unit test.
//
// Path 1 (the norm): an RLS-respecting upsert. Covers "same user again"
// (bump last_seen_at, un-disable) and "same tenant, different user" (re-own).
// Path 2 (rare): the token's current row belongs to a DIFFERENT tenant — same
// phone, another shop — which RLS hides from us, so the upsert raises on the
// unique index. Re-own it through the one SECURITY DEFINER function the
// migration ships for exactly this. Either way `deviceName` is COALESCEd: a
// re-register that omits it (token rotation, app update — §8.5) keeps the
// stored label instead of wiping it.

import { sql } from "drizzle-orm";

import { withTenant } from "@/lib/db";
import { logger } from "@/lib/logger";

// SEC-28 (A2-14): every registration goes through push_token_claim
// (migration 0079), which decides ownership in one statement:
//   created    — a token nobody had
//   refreshed  — the caller already owns it (bump last_seen_at, un-disable,
//                keep the stored label when deviceName is omitted)
//   reowned    — another user held it and the claim comes from the SAME app
//                install (shared tablet: staff signed out, owner signed in),
//                or from a known install for a legacy row with no install yet
//   refused    — another user / tenant holds it from a different install:
//                knowing a token no longer lets anyone take it over.

export interface RegisterPushTokenInput {
  token: string;
  platform: "ios" | "android";
  deviceName?: string | null;
  /** Server-derived (auth_devices.install_id of the caller's device row),
   *  never taken from the request body. Null for a caller with no device. */
  installId?: string | null;
}

export type PushTokenClaim = "created" | "refreshed" | "reowned" | "refused";

export async function registerPushToken(
  tenantId: string,
  userId: string,
  input: RegisterPushTokenInput,
): Promise<{ reowned: boolean; outcome: PushTokenClaim }> {
  const { token, platform } = input;
  const deviceName = input.deviceName ?? null;
  const installId = input.installId ?? null;
  const outcome = await withTenant(tenantId, async (tx) => {
    const rows = (await tx.execute(
      sql`select push_token_claim(${token}, ${tenantId}::uuid, ${userId}::uuid, ${platform}, ${deviceName}, ${installId}) as outcome`,
    )) as unknown as Array<{ outcome: PushTokenClaim }>;
    const list = Array.isArray(rows) ? rows : ((rows as { rows?: Array<{ outcome: PushTokenClaim }> }).rows ?? []);
    return (list[0]?.outcome ?? "refused") as PushTokenClaim;
  });
  if (outcome === "refused") {
    logger.warn({ event: "push.token_claim_refused", tenantId, userId, platform });
  } else {
    logger.info({ event: "push.token_registered", tenantId, userId, platform, outcome });
  }
  return { reowned: outcome === "reowned", outcome };
}
