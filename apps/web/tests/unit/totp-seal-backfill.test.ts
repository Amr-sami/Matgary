/**
 * Info item — TOTP secrets sealed lazily. The operator backfill seals every
 * plaintext secret in users and admins, keeps them verifiable, never touches
 * sealed rows, and is idempotent. Real Postgres.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import bcrypt from "bcryptjs";
import { sql } from "drizzle-orm";

process.env.AUTH_SECRET ??= "totp-seal-backfill-secret";
vi.mock("next-auth", () => ({
  default: () => ({ handlers: {}, signIn: async () => {}, signOut: async () => {}, auth: async () => null }),
}));
vi.mock("next-auth/providers/credentials", () => ({ default: (c: unknown) => c }));
vi.mock("@auth/drizzle-adapter", () => ({ DrizzleAdapter: () => ({}) }));

const { db } = await import("@/lib/db");
const { getAdminDb } = await import("@/lib/admin/db");
const { sealLegacyTotpSecrets } = await import("@/lib/totp-seal-backfill");
const { generateTotpSecret, verifyTotp } = await import("@/lib/totp");
const { openTotpSecret, sealTotpSecret, isLegacyTotpSecret } = await import("@/lib/totp-secret");
const F = await import("./_auth-fixtures");
const { totpCode } = await import("./_totp");

const ADMIN_EMAIL = `seal-admin-${Date.now()}@fixture.test`;
const USER_LEGACY = generateTotpSecret();
const ADMIN_LEGACY = generateTotpSecret();
const ALREADY = generateTotpSecret();
let fx: Awaited<ReturnType<typeof F.makeTenant>>;
let fx2: Awaited<ReturnType<typeof F.makeTenant>>;
let alreadySealed = "";

beforeAll(async () => {
  fx = await F.makeTenant("seal");
  fx2 = await F.makeTenant("seal2");
  alreadySealed = sealTotpSecret(ALREADY);
  await db.execute(sql`UPDATE users SET totp_secret = ${USER_LEGACY}, totp_enabled_at = now() WHERE id = ${fx.ownerId}`);
  await db.execute(sql`UPDATE users SET totp_secret = ${alreadySealed}, totp_enabled_at = now() WHERE id = ${fx2.ownerId}`);
  await getAdminDb().execute(sql`
    INSERT INTO admins (email, password_hash, display_name, role, must_rotate, totp_secret, totp_enabled_at)
    VALUES (${ADMIN_EMAIL}, ${await bcrypt.hash("x-unused-x", 4)}, 'Seal', 'ops_admin', false, ${ADMIN_LEGACY}, now())
  `);
}, 60_000);

afterAll(async () => {
  await F.dropTenant(fx.tenantId);
  await F.dropTenant(fx2.tenantId);
  await getAdminDb().execute(sql`DELETE FROM admins WHERE email = ${ADMIN_EMAIL}`);
}, 60_000);

async function userSecret(id: string) {
  const [r] = await F.rows<{ s: string }>(db.execute(sql`SELECT totp_secret AS s FROM users WHERE id = ${id}`));
  return r.s;
}
async function adminSecret() {
  const [r] = await F.rows<{ s: string }>(
    getAdminDb().execute(sql`SELECT totp_secret AS s FROM admins WHERE email = ${ADMIN_EMAIL}`),
  );
  return r.s;
}

describe("sealLegacyTotpSecrets", () => {
  it("dry run counts but writes nothing", async () => {
    const reports = await sealLegacyTotpSecrets({ usersDb: db, adminsDb: getAdminDb(), dryRun: true });
    expect(reports.find((r) => r.table === "users")!.legacy).toBeGreaterThanOrEqual(1);
    expect(reports.find((r) => r.table === "admins")!.legacy).toBeGreaterThanOrEqual(1);
    expect(await userSecret(fx.ownerId)).toBe(USER_LEGACY);
  });

  it("seals users and admins; the secrets still verify; sealed rows untouched; idempotent", async () => {
    await sealLegacyTotpSecrets({ usersDb: db, adminsDb: getAdminDb() });
    const u = await userSecret(fx.ownerId);
    const a = await adminSecret();
    expect(isLegacyTotpSecret(u)).toBe(false);
    expect(isLegacyTotpSecret(a)).toBe(false);
    expect(u).not.toContain(USER_LEGACY);
    expect(verifyTotp(totpCode(USER_LEGACY), openTotpSecret(u))).toBe(true);
    expect(openTotpSecret(a)).toBe(ADMIN_LEGACY);
    expect(await userSecret(fx2.ownerId)).toBe(alreadySealed);

    const again = await sealLegacyTotpSecrets({ usersDb: db, adminsDb: getAdminDb() });
    // Nothing of ours left to seal (other suites' rows may exist in a shared DB).
    expect(await userSecret(fx.ownerId)).toBe(u);
    expect(await adminSecret()).toBe(a);
    expect(again.every((r) => r.skipped === 0)).toBe(true);
  });
});
