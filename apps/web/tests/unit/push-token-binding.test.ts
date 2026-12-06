/**
 * L-A3 — push token takeover residuals (migration 0086, push_token_claim).
 *
 * A token held by ANOTHER user moves only when the claim comes from the same
 * install AND the previous holder no longer uses it there (their token row was
 * disabled by logout, or they have no live device session on that install).
 * A legacy row with no install id is never claimed across users while its
 * holder still uses it. Real Postgres.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

process.env.AUTH_SECRET ??= "push-token-binding-secret";
vi.mock("next-auth", () => ({
  default: () => ({ handlers: {}, signIn: async () => {}, signOut: async () => {}, auth: async () => null }),
}));
vi.mock("next-auth/providers/credentials", () => ({ default: (c: unknown) => c }));
vi.mock("@auth/drizzle-adapter", () => ({ DrizzleAdapter: () => ({}) }));

const { getAdminDb } = await import("@/lib/admin/db");
const { registerPushToken } = await import("@/lib/push/register");
const F = await import("./_auth-fixtures");

let fx: Awaited<ReturnType<typeof F.makeTenant>>;
let fy: Awaited<ReturnType<typeof F.makeTenant>>;
let victim: { userId: string };
let attacker: { userId: string };

const tok = () => `ExponentPushToken[b${randomBytes(8).toString("hex")}]`;
const install = () => `inst-${randomBytes(6).toString("hex")}`;

beforeAll(async () => {
  fx = await F.makeTenant("pushb");
  fy = await F.makeTenant("pushc");
  victim = await F.makeStaff(fx, ["view_sales"]);
  attacker = { userId: fy.ownerId };
}, 60_000);

afterAll(async () => {
  await F.dropTenant(fx.tenantId);
  await F.dropTenant(fy.tenantId);
}, 60_000);

const adb = () => getAdminDb();

async function seedToken(token: string, userId: string, tenantId: string, installId: string | null) {
  await adb().execute(sql`
    INSERT INTO push_tokens (tenant_id, user_id, expo_token, platform, install_id, last_seen_at)
    VALUES (${tenantId}::uuid, ${userId}::uuid, ${token}, 'ios', ${installId}, now())
  `);
}
async function liveDevice(userId: string, tenantId: string, installId: string): Promise<string> {
  const rows = (await adb().execute(sql`
    INSERT INTO auth_devices (user_id, tenant_id, refresh_token_hash, install_id, expires_at)
    VALUES (${userId}::uuid, ${tenantId}::uuid, ${randomBytes(32).toString("hex")}, ${installId}, now() + interval '1 day')
    RETURNING id::text AS id
  `)) as unknown as Array<{ id: string }>;
  return rows[0].id;
}
async function holder(token: string): Promise<string> {
  const rows = (await adb().execute(sql`SELECT user_id::text AS u FROM push_tokens WHERE expo_token = ${token}`)) as unknown as Array<{ u: string }>;
  return rows[0].u;
}

describe("L-A3 — push_token_claim", () => {
  it("a legacy (no install) row in use is not claimable by another user", async () => {
    const t = tok();
    await seedToken(t, victim.userId, fx.tenantId, null);
    const r = await registerPushToken(fy.tenantId, attacker.userId, { token: t, platform: "ios", installId: install() });
    expect(r.outcome).toBe("refused");
    expect(await holder(t)).toBe(victim.userId);
  });

  it("a legacy row whose holder signed out (disabled) can be taken by a known install", async () => {
    const t = tok();
    await seedToken(t, victim.userId, fx.tenantId, null);
    await adb().execute(sql`UPDATE push_tokens SET disabled_at = now() WHERE expo_token = ${t}`);
    const r = await registerPushToken(fy.tenantId, attacker.userId, { token: t, platform: "ios", installId: install() });
    expect(r.outcome).toBe("reowned");
  });

  it("a caller with no install id never takes another user's token", async () => {
    const t = tok();
    await seedToken(t, victim.userId, fx.tenantId, null);
    await adb().execute(sql`UPDATE push_tokens SET disabled_at = now() WHERE expo_token = ${t}`);
    const r = await registerPushToken(fy.tenantId, attacker.userId, { token: t, platform: "ios", installId: null });
    expect(r.outcome).toBe("refused");
  });

  it("same (spoofed) install id while the holder is still signed in there → refused", async () => {
    const t = tok();
    const inst = install();
    await seedToken(t, victim.userId, fx.tenantId, inst);
    await liveDevice(victim.userId, fx.tenantId, inst);
    const r = await registerPushToken(fy.tenantId, attacker.userId, { token: t, platform: "ios", installId: inst });
    expect(r.outcome).toBe("refused");
    expect(await holder(t)).toBe(victim.userId);
  });

  it("shared tablet: the holder signed out on that install → the next user takes it over", async () => {
    const t = tok();
    const inst = install();
    await seedToken(t, victim.userId, fx.tenantId, inst);
    const dev = await liveDevice(victim.userId, fx.tenantId, inst);
    await adb().execute(sql`UPDATE auth_devices SET revoked_at = now(), revoked_reason = 'logout' WHERE id = ${dev}::uuid`);
    const r = await registerPushToken(fx.tenantId, fx.ownerId, { token: t, platform: "ios", installId: inst });
    expect(r.outcome).toBe("reowned");
    expect(await holder(t)).toBe(fx.ownerId);
  });

  it("a different install is refused regardless", async () => {
    const t = tok();
    await seedToken(t, victim.userId, fx.tenantId, install());
    await adb().execute(sql`UPDATE push_tokens SET disabled_at = now() WHERE expo_token = ${t}`);
    const r = await registerPushToken(fy.tenantId, attacker.userId, { token: t, platform: "ios", installId: install() });
    expect(r.outcome).toBe("refused");
  });

  it("the holder refreshing their own token still works and binds a legacy row", async () => {
    const t = tok();
    const inst = install();
    await seedToken(t, victim.userId, fx.tenantId, null);
    const r = await registerPushToken(fx.tenantId, victim.userId, { token: t, platform: "ios", installId: inst });
    expect(r.outcome).toBe("refreshed");
    const rows = (await adb().execute(sql`SELECT install_id FROM push_tokens WHERE expo_token = ${t}`)) as unknown as Array<{ install_id: string }>;
    expect(rows[0].install_id).toBe(inst);
  });
});
