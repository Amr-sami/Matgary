import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import { admins } from "@/lib/db/schema";
import { getAdminDb } from "@/lib/admin/db";
import { comparePassword } from "@/lib/admin/auth";
import {
  ADMIN_SESSION_COOKIE,
  SESSION_ABS_TTL_MS,
  createSession,
} from "@/lib/admin/session";
import { gateAdminTotpAttempt, gateLoginAttempt } from "@/lib/admin/rate-limit";
import { verifyTotpOnce } from "@/lib/totp-replay";
import { isLegacyTotpSecret, openTotpSecret, sealTotpSecret } from "@/lib/totp-secret";
import { logAuditEvent } from "@/lib/admin/audit";
import { clientIp } from "@/lib/request-ip";
import { zText } from "@/lib/validation/schemas";
import { foldDigitCode } from "@/lib/validation/request-rules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  email: z.string().trim().email().max(200),
  password: z.string().min(1).max(200),
  /** SEC-22 — authenticator code; required once the admin has enrolled. */
  totp: z.preprocess(foldDigitCode, zText(10, 6)).optional(),
});

// Identical generic response for "no such email" and "wrong password". Never
// leak which is which — that would let an attacker enumerate admins.
const GENERIC_DENIED = { error: "INVALID_CREDENTIALS" } as const;

/** bcrypt hash of no real password — compared for an unknown email. */
const DUMMY_HASH = "$2a$12$abcdefghijklmnopqrstuvwxyz012345678901234567890123456";

function rateLimited(retryAfterMs?: number): NextResponse {
  return NextResponse.json(
    { error: "RATE_LIMITED" },
    {
      status: 429,
      headers: retryAfterMs
        ? { "Retry-After": String(Math.max(1, Math.ceil((retryAfterMs - Date.now()) / 1000))) }
        : undefined,
    },
  );
}

export async function POST(req: NextRequest) {
  const ip = clientIp(req);
  const ua = req.headers.get("user-agent") ?? null;

  const body = await req.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(GENERIC_DENIED, { status: 401 });
  }
  const { email, password, totp } = parsed.data;

  // SEC-22 / SEC-15 — per-IP and per-account buckets, reserved atomically
  // BEFORE bcrypt so a parallel burst cannot exceed them, released only on a
  // fully successful login. No global bucket: an anonymous client can no
  // longer keep every admin out.
  const gate = await gateLoginAttempt(ip, email);
  if (!gate.ok) return rateLimited(gate.retryAfterMs);

  const db = getAdminDb();
  const rows = await db
    .select({
      id: admins.id,
      email: admins.email,
      passwordHash: admins.passwordHash,
      disabledAt: admins.disabledAt,
      lockedUntil: admins.lockedUntil,
      failedAttempts: admins.failedAttempts,
      mustRotate: admins.mustRotate,
      totpSecret: admins.totpSecret,
      totpEnabledAt: admins.totpEnabledAt,
    })
    .from(admins)
    .where(eq(admins.email, email.toLowerCase()))
    .limit(1);
  const admin = rows[0];

  // Comparable time whether or not the email exists.
  const matches = await comparePassword(password, admin?.passwordHash ?? DUMMY_HASH);
  if (!admin) {
    return NextResponse.json(GENERIC_DENIED, { status: 401 });
  }

  if (admin.disabledAt) {
    await logAuditEvent({
      adminId: admin.id,
      action: "auth.login.disabled_admin_attempt",
      ip,
      userAgent: ua,
    });
    return NextResponse.json(GENERIC_DENIED, { status: 401 });
  }

  if (admin.lockedUntil && admin.lockedUntil > new Date()) {
    // Same body as the rate limiter, so a lock does not reveal that the
    // email is an admin account.
    return rateLimited(admin.lockedUntil.getTime());
  }

  if (!matches) {
    // Atomic increment (the old read-modify-write lost counts under bursts).
    await db
      .update(admins)
      .set({ failedAttempts: sql`${admins.failedAttempts} + 1` })
      .where(eq(admins.id, admin.id));
    return NextResponse.json(GENERIC_DENIED, { status: 401 });
  }

  // ── Second factor ────────────────────────────────────────────────────
  // Enrolled admin: the code is required on this request. Not yet enrolled
  // (every admin right after this change): the password opens a session
  // that can ONLY reach the MFA enrolment endpoints (requireAdmin's wall),
  // so nobody is locked out and no admin API answers before enrolment.
  let mfaVerified = false;
  if (admin.totpEnabledAt && admin.totpSecret) {
    if (!totp) {
      // The password was right; give its slots back so the two-step form
      // does not double-spend the budget. Reveals nothing an attacker
      // without the password can use.
      await gate.release();
      return NextResponse.json({ error: "TOTP_REQUIRED" }, { status: 401 });
    }
    const totpGate = await gateAdminTotpAttempt(admin.id);
    if (!totpGate.ok) return rateLimited(totpGate.retryAfterMs);
    // L-A2 — the code's time step is consumed (no replay within ~90 s).
    if (!(await verifyTotpOnce(`admin:${admin.id}`, totp.replace(/\s+/g, ""), openTotpSecret(admin.totpSecret)))) {
      await logAuditEvent({ adminId: admin.id, action: "auth.login.bad_totp", ip, userAgent: ua });
      return NextResponse.json({ error: "INVALID_TOTP" }, { status: 401 });
    }
    if (isLegacyTotpSecret(admin.totpSecret)) {
      await db
        .update(admins)
        .set({ totpSecret: sealTotpSecret(admin.totpSecret) })
        .where(eq(admins.id, admin.id));
    }
    await totpGate.release();
    mfaVerified = true;
  }
  await gate.release();

  // Successful login. Reset counters, stamp last_login_*, create the session.
  await db
    .update(admins)
    .set({
      failedAttempts: 0,
      lockedUntil: null,
      lastLoginAt: sql`now()`,
      lastLoginIp: ip,
    })
    .where(eq(admins.id, admin.id));

  const session = await createSession({
    adminId: admin.id,
    ip,
    userAgent: ua,
    mfaVerified,
  });

  await logAuditEvent({
    adminId: admin.id,
    action: "auth.login",
    ip,
    userAgent: ua,
    after: { mfaVerified },
  });

  const res = NextResponse.json({
    ok: true,
    mustRotate: admin.mustRotate,
    mfaEnrollmentRequired: !mfaVerified,
    redirectTo: !mfaVerified
      ? "/admin/account/mfa"
      : admin.mustRotate
        ? "/admin/account/password?required=1"
        : "/admin",
  });
  res.cookies.set(ADMIN_SESSION_COOKIE, session.token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    path: "/",
    maxAge: Math.floor(SESSION_ABS_TTL_MS / 1000),
  });
  return res;
}
