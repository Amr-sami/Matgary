/**
 * Shared fixtures for the session-revocation / authorization regression
 * tests (security remediation, auth workstream). NOT a test file itself.
 *
 * Builds a real tenant through the real signup path (createAccount) plus
 * real staff (addTeamMember) in the test database, and mints the two kinds of
 * EXISTING session the app hands out:
 *
 *   - a web cookie session: the Auth.js JWT claims exactly as the jwt
 *     callback wrote them at sign-in (`cookieClaims`). Tests replay this
 *     frozen object on every request — `auth()` never rewrites the cookie —
 *     through the real callbacks (see the next-auth mock in each test);
 *   - a native access token: a real HS256 token from signAccessToken with
 *     the claims mintNativeSession would have put in it, bound to a real
 *     auth_devices row.
 */
import { randomBytes, createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { db, withTenant } from "@/lib/db";
import { createAccount } from "@/lib/auth/create-account";
import { resolveTenantContext } from "@/lib/auth";
import { addTeamMember } from "@/lib/repo/team";
import { signAccessToken } from "@/lib/api/native-token";
import type { Permission } from "@/lib/permissions";

export const PASSWORD = "Fixture-Pass-123";

export interface Fixture {
  tenantId: string;
  branchId: string;
  slug: string;
  ownerId: string;
  ownerEmail: string;
}

function rand(n = 6): string {
  return randomBytes(n).toString("hex").slice(0, n);
}

export async function rows<T>(q: Promise<unknown>): Promise<T[]> {
  const r = (await q) as unknown;
  return Array.isArray(r) ? (r as T[]) : ((r as { rows?: T[] }).rows ?? []);
}

export async function makeTenant(prefix: string): Promise<Fixture> {
  const slug = `${prefix}-${rand(8)}`.toLowerCase();
  const email = `${slug}@fixture.test`;
  const res = await createAccount(
    { email, password: PASSWORD, storeName: `Store ${slug}`, storeHandle: slug },
    "ar",
  );
  if (!res.ok) throw new Error(`createAccount failed: ${res.code}`);
  const [b] = await rows<{ id: string }>(
    withTenant(res.tenantId, (tx) =>
      tx.execute(sql`SELECT id::text AS id FROM branches WHERE tenant_id = ${res.tenantId} AND is_primary`),
    ),
  );
  return { tenantId: res.tenantId, branchId: b.id, slug, ownerId: res.userId, ownerEmail: email };
}

export async function makeStaff(
  f: Fixture,
  permissions: Permission[],
  username = `s${rand(6)}`,
): Promise<{ userId: string; email: string }> {
  const m = await addTeamMember(f.tenantId, {
    username,
    displayName: username,
    password: PASSWORD,
    permissions,
    branchId: f.branchId,
  });
  // Fixtures start "settled": not forced to rotate.
  await db.execute(sql`UPDATE users SET must_change_password = false WHERE id = ${m.userId}`);
  return { userId: m.userId, email: m.loginEmail };
}

/** The JWT claims Auth.js holds for a user who signed in NOW. */
export async function cookieClaims(userId: string): Promise<Record<string, unknown>> {
  const ctx = await resolveTenantContext(userId);
  return {
    id: userId,
    tenantId: ctx.tenantId,
    tenantSlug: ctx.tenantSlug,
    role: ctx.role,
    permissions: ctx.permissions,
    onboardingComplete: ctx.onboardingComplete,
    mustChangePassword: ctx.mustChangePassword,
    subscriptionAccessActive: ctx.subscriptionAccessActive,
    subscriptionStatus: ctx.subscriptionStatus,
    tv: ctx.tokenVersion,
    locale: ctx.locale,
    tenantSuspendedAt: ctx.tenantSuspendedAt?.toISOString() ?? null,
    tenantSuspendedReason: ctx.tenantSuspendedReason,
    isDemo: ctx.isDemo,
  };
}

/** A native session minted NOW: auth_devices row + access token. */
export async function nativeSession(
  userId: string,
  installId: string | null = `install-${rand(8)}`,
): Promise<{ bearer: string; deviceId: string; refreshHash: string }> {
  const ctx = await resolveTenantContext(userId);
  const refreshHash = createHash("sha256").update(randomBytes(32)).digest("hex");
  const [d] = await rows<{ id: string }>(
    withTenant(ctx.tenantId!, (tx) => tx.execute(sql`
      INSERT INTO auth_devices (user_id, tenant_id, refresh_token_hash, install_id, token_version, expires_at)
      VALUES (${userId}, ${ctx.tenantId}, ${refreshHash}, ${installId}, ${ctx.tokenVersion}, now() + interval '90 days')
      RETURNING id::text AS id
    `)),
  );
  const token = await signAccessToken({
    sub: userId,
    tenantId: ctx.tenantId!,
    role: ctx.role,
    permissions: ctx.permissions,
    tv: ctx.tokenVersion,
    did: d.id,
    susp: ctx.tenantSuspendedAt?.toISOString() ?? null,
    mcp: ctx.mustChangePassword,
    sub_ok: ctx.subscriptionAccessActive,
  });
  return { bearer: `Bearer ${token}`, deviceId: d.id, refreshHash };
}

export async function deviceRevoked(deviceId: string): Promise<boolean> {
  const [r] = await rows<{ revoked: boolean }>(
    db.execute(sql`SELECT (revoked_at IS NOT NULL) AS revoked FROM auth_devices WHERE id = ${deviceId}`),
  );
  // A row that is gone (user deleted → cascade) is revoked too.
  return r ? r.revoked : true;
}

/** Best-effort cleanup — the test database is isolated, so a leftover row
 *  is harmless. */
export async function dropTenant(tenantId: string): Promise<void> {
  try {
    const users = await rows<{ id: string }>(
      db.execute(sql`SELECT user_id::text AS id FROM tenant_members WHERE tenant_id = ${tenantId}`),
    );
    await db.execute(sql`DELETE FROM tenant_members WHERE tenant_id = ${tenantId}`);
    await db.execute(sql`DELETE FROM tenants WHERE id = ${tenantId}`);
    for (const u of users) await db.execute(sql`DELETE FROM users WHERE id = ${u.id}`);
  } catch {
    /* leave it */
  }
}
