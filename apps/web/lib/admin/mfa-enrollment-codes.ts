// M-7 — one-time admin MFA enrolment codes (migration 0086).
//
// First enrolment used to be trust-on-first-use: the password alone opened a
// session that could enrol ITS OWN authenticator, so a stolen or freshly
// issued admin password was a full admin with MFA in the thief's phone.
// Enrolment now also needs a code that only someone with a SECOND, separate
// authority can mint:
//
//   - an MFA-verified super_admin, from /admin/admins (POST
//     /api/admin/admins/[id]/mfa-enrollment-code), for another admin;
//   - the operator CLI on the server (scripts/admin-mfa-enrollment-code.ts),
//     for the very first super_admin — there is no web path for that.
//
// The issuer hands the code over OUT OF BAND (phone call, in person), never
// in the same message as the temporary password. Properties:
//   - ~119 bits of randomness; only SHA-256(code) is stored;
//   - 60-minute lifetime, single use (atomic UPDATE … WHERE used_at IS NULL);
//   - issuing a new code revokes the admin's outstanding ones;
//   - refused for an admin who already enrolled, is disabled, or is the
//     issuer themselves;
//   - every issue is audited (never the code itself).

import { createHash, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { getAdminDb } from "./db";
import { logAuditEvent } from "./audit";
import { rateLimitReserve } from "@/lib/ratelimit";

export const ENROLLMENT_CODE_TTL_MIN = 60;
const CODE_LEN = 24;
// No 0/O/1/I/L — read aloud over the phone without ambiguity.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export class EnrollmentCodeError extends Error {
  code: string;
  status: number;
  constructor(code: string, status: number) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

function rowsOf<T>(r: unknown): T[] {
  return (Array.isArray(r) ? r : ((r as { rows?: T[] }).rows ?? [])) as T[];
}

/** Uniform over ALPHABET (reject sampling), grouped XXXX-XXXX-… for reading. */
export function generateEnrollmentCode(): string {
  const max = ALPHABET.length;
  const threshold = Math.floor(256 / max) * max;
  let out = "";
  while (out.length < CODE_LEN) {
    for (const b of randomBytes(CODE_LEN * 2)) {
      if (b < threshold && out.length < CODE_LEN) out += ALPHABET[b % max];
    }
  }
  return out.match(/.{1,4}/g)!.join("-");
}

/** Case-, space- and dash-insensitive; Arabic users may type lowercase. */
export function normalizeEnrollmentCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function hashEnrollmentCode(input: string): string {
  return createHash("sha256").update(normalizeEnrollmentCode(input), "utf8").digest("hex");
}

export interface IssuedEnrollmentCode {
  code: string;
  expiresAt: Date;
}

/**
 * Mint a code for `targetAdminId`. `issuerAdminId` null = the operator CLI
 * (audited under the target's id with via=cli; there is no session).
 */
export async function issueAdminMfaEnrollmentCode(args: {
  targetAdminId: string;
  issuerAdminId: string | null;
  via: "admin" | "cli";
  ip?: string | null;
  userAgent?: string | null;
}): Promise<IssuedEnrollmentCode> {
  if (args.via === "admin" && !args.issuerAdminId) throw new EnrollmentCodeError("ISSUER_REQUIRED", 400);
  if (args.issuerAdminId && args.issuerAdminId === args.targetAdminId) {
    throw new EnrollmentCodeError("SELF_TARGET", 409);
  }
  const db = getAdminDb();
  const code = generateEnrollmentCode();
  const codeHash = hashEnrollmentCode(code);

  const issued = await db.transaction(async (tx) => {
    // Lock the target so two issuers (or an issue racing an enrolment) serialise.
    const [target] = rowsOf<{ id: string; email: string; enrolled: boolean; disabled: boolean }>(
      await tx.execute(sql`
        SELECT id::text AS id, email, (totp_enabled_at IS NOT NULL) AS enrolled,
               (disabled_at IS NOT NULL) AS disabled
          FROM admins WHERE id = ${args.targetAdminId}::uuid FOR UPDATE
      `),
    );
    if (!target) throw new EnrollmentCodeError("NOT_FOUND", 404);
    if (target.disabled) throw new EnrollmentCodeError("ADMIN_DISABLED", 409);
    if (target.enrolled) throw new EnrollmentCodeError("ALREADY_ENROLLED", 409);
    const revoked = rowsOf<{ id: string }>(
      await tx.execute(sql`
        UPDATE admin_mfa_enrollment_codes SET revoked_at = now()
         WHERE admin_id = ${args.targetAdminId}::uuid AND used_at IS NULL AND revoked_at IS NULL
        RETURNING id::text AS id
      `),
    );
    const [row] = rowsOf<{ id: string; expires_at: Date | string }>(
      await tx.execute(sql`
        INSERT INTO admin_mfa_enrollment_codes
          (admin_id, code_hash, issued_by_admin_id, issued_via, expires_at)
        VALUES (${args.targetAdminId}::uuid, ${codeHash}, ${args.issuerAdminId}::uuid, ${args.via},
                now() + make_interval(mins => ${ENROLLMENT_CODE_TTL_MIN}))
        RETURNING id::text AS id, expires_at
      `),
    );
    return { id: row.id, expiresAt: new Date(row.expires_at), email: target.email, revoked: revoked.length };
  });

  await logAuditEvent({
    adminId: args.issuerAdminId ?? args.targetAdminId,
    action: "admin.mfa_enrollment_code_issued",
    targetKind: "admin",
    targetId: args.targetAdminId,
    ip: args.ip ?? null,
    userAgent: args.userAgent ?? null,
    before: null,
    after: {
      email: issued.email,
      via: args.via,
      codeId: issued.id,
      expiresAt: issued.expiresAt.toISOString(),
      revokedPrevious: issued.revoked,
    },
  });
  return { code, expiresAt: issued.expiresAt };
}

/** Per-admin budget for enrolment-code guesses (fails closed). */
export async function gateEnrollmentCodeAttempt(adminId: string) {
  return rateLimitReserve("admin.mfa_enroll_code", adminId, {
    limit: 5,
    windowSec: 15 * 60,
    failClosed: true,
  });
}

/** The id of a live (unused, unrevoked, unexpired) code of `adminId` matching
 *  `input`, or null. Does NOT consume it — `consumeEnrollmentCode` does, in
 *  the same transaction that commits the enrolment. */
export async function findLiveEnrollmentCode(adminId: string, input: string): Promise<string | null> {
  if (normalizeEnrollmentCode(input).length !== CODE_LEN) return null;
  const [row] = rowsOf<{ id: string }>(
    await getAdminDb().execute(sql`
      SELECT id::text AS id FROM admin_mfa_enrollment_codes
       WHERE admin_id = ${adminId}::uuid AND code_hash = ${hashEnrollmentCode(input)}
         AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()
       LIMIT 1
    `),
  );
  return row?.id ?? null;
}

type Executor = { execute: (q: ReturnType<typeof sql>) => Promise<unknown> };

/** Atomically mark the code used. False when it was used, revoked or expired
 *  in the meantime. */
export async function consumeEnrollmentCode(tx: Executor, adminId: string, codeId: string): Promise<boolean> {
  const rows = rowsOf<{ id: string }>(
    await tx.execute(sql`
      UPDATE admin_mfa_enrollment_codes SET used_at = now()
       WHERE id = ${codeId}::uuid AND admin_id = ${adminId}::uuid
         AND used_at IS NULL AND revoked_at IS NULL AND expires_at > now()
      RETURNING id::text AS id
    `),
  );
  return rows.length === 1;
}

/** Look an admin up by email for the CLI. */
export async function adminIdByEmail(email: string): Promise<string | null> {
  const [row] = rowsOf<{ id: string }>(
    await getAdminDb().execute(sql`SELECT id::text AS id FROM admins WHERE email = ${email.trim().toLowerCase()} LIMIT 1`),
  );
  return row?.id ?? null;
}
