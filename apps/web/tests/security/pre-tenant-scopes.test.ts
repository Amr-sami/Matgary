/**
 * SEC-18 residual (L-B3) / SEC-19 residual — migration 0088.
 *
 * tenants, tenant_members and auth_devices used to be fully readable and
 * writable by the app role whenever app.tenant_id was unset. Now a missing
 * tenant context sees and changes NOTHING; the genuine pre-tenant paths use a
 * named, narrow scope (user, token hash, tenant directory) or a boolean
 * SECURITY DEFINER check. The app role also lost UPDATE on admin-only columns.
 *
 * Real DB as the app role through lib/db (skipped unless DATABASE_URL names a
 * "test" database). Synthetic rows only.
 */
import { createHash, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";

import {
  db,
  isAuthInstallSeen,
  isTenantSlugTaken,
  withTenant,
  withTenantDirectory,
  withTokenLookup,
  withUserScope,
} from "@/lib/db";
import { billingPayLinks, branches, subscriptions, tenantMembers, tenants, users } from "@/lib/db/schema";

const hasTestDb = /test/i.test(process.env.DATABASE_URL ?? "");
const tag = () => Math.random().toString(36).slice(2, 8);
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

type Shop = { tenantId: string; userId: string; slug: string; refreshHash: string; installId: string };

async function makeShop(name: string): Promise<Shop> {
  const slug = `pts-${tag()}`;
  const refreshHash = hash(randomUUID());
  const installId = `pts-install-${randomUUID()}`;
  const s = await db.transaction(async (tx) => {
    const [u] = await tx.insert(users).values({ email: `pts-${tag()}-${Date.now()}@sec.test`, passwordHash: "x" }).returning({ id: users.id });
    // No context set: the 0088 trigger enters the new tenant's own context.
    const [t] = await tx.insert(tenants).values({ name, slug }).returning({ id: tenants.id });
    await tx.insert(branches).values({ tenantId: t.id, slug: "main", name, isPrimary: true });
    await tx.insert(tenantMembers).values({ tenantId: t.id, userId: u.id, role: "owner" });
    await tx.execute(sql`
      INSERT INTO auth_devices (user_id, tenant_id, refresh_token_hash, install_id, expires_at)
      VALUES (${u.id}, ${t.id}, ${refreshHash}, ${installId}, now() + interval '30 days')`);
    await tx.insert(subscriptions).values({ tenantId: t.id, trialEndsAt: new Date(Date.now() + 86_400_000) });
    return { tenantId: t.id, userId: u.id };
  });
  return { ...s, slug, refreshHash, installId };
}

const count = async (q: Promise<unknown>) => (q as Promise<Array<{ n: number }>>).then((r) => Number(r[0]!.n));
const denied = (q: Promise<unknown>) =>
  q.then(
    () => "ok",
    (e: unknown) => ((e as { cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code) ?? "error",
  );

let A: Shop;
let B: Shop;

beforeAll(async () => {
  if (!hasTestDb) return;
  A = await makeShop("PTS A");
  B = await makeShop("PTS B");
});

describe.skipIf(!hasTestDb)("0088 no tenant context: nothing visible, nothing writable", () => {
  it("cannot list tenants, members or devices", async () => {
    expect(await count(db.execute(sql`SELECT count(*)::int AS n FROM tenants`))).toBe(0);
    expect(await count(db.execute(sql`SELECT count(*)::int AS n FROM tenant_members`))).toBe(0);
    expect(await count(db.execute(sql`SELECT count(*)::int AS n FROM auth_devices`))).toBe(0);
    // Even with an exact filter (the "bare db with a wrong filter" case).
    expect(await db.select().from(tenants).where(eq(tenants.id, A.tenantId))).toEqual([]);
  });

  it("cannot modify other tenants' rows", async () => {
    const upd = await db.update(tenants).set({ name: "hijacked" }).where(eq(tenants.id, A.tenantId)).returning({ id: tenants.id });
    expect(upd).toEqual([]);
    const del = await db.delete(tenantMembers).where(eq(tenantMembers.tenantId, A.tenantId)).returning({ u: tenantMembers.userId });
    expect(del).toEqual([]);
    const dev = (await db.execute(sql`UPDATE auth_devices SET revoked_at = now() WHERE user_id = ${A.userId} RETURNING id`)) as unknown as unknown[];
    expect(dev).toEqual([]);
    expect(await denied(db.insert(tenantMembers).values({ tenantId: A.tenantId, userId: B.userId, role: "staff" }))).toBe("42501");
    expect(
      await denied(
        db.execute(sql`INSERT INTO auth_devices (user_id, tenant_id, refresh_token_hash, expires_at)
                       VALUES (${B.userId}, ${A.tenantId}, ${hash(randomUUID())}, now() + interval '1 day')`),
      ),
    ).toBe("42501");
    const [still] = await withTenant(A.tenantId, (tx) => tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, A.tenantId)));
    expect(still!.name).toBe("PTS A");
  });

  it("creating a tenant enters only that tenant's context", async () => {
    const seen = await db.transaction(async (tx) => {
      const [t] = await tx.insert(tenants).values({ name: "PTS new", slug: `pts-${tag()}` }).returning({ id: tenants.id });
      const rows = await tx.select({ id: tenants.id }).from(tenants);
      return { id: t.id, rows: rows.map((r) => r.id) };
    });
    expect(seen.rows).toEqual([seen.id]);
  });
});

describe.skipIf(!hasTestDb)("0088 named scopes are narrow", () => {
  it("user scope: own membership and devices only; members are read-only", async () => {
    const m = await withUserScope(A.userId, (tx) => tx.select({ t: tenantMembers.tenantId, u: tenantMembers.userId }).from(tenantMembers));
    expect(m).toEqual([{ t: A.tenantId, u: A.userId }]);
    const devs = (await withUserScope(A.userId, (tx) => tx.execute(sql`SELECT user_id FROM auth_devices`))) as unknown as Array<{ user_id: string }>;
    expect(devs.length).toBeGreaterThan(0);
    expect(devs.every((d) => d.user_id === A.userId)).toBe(true);
    const tn = await withUserScope(A.userId, (tx) => tx.select({ id: tenants.id }).from(tenants));
    expect(tn).toEqual([]);
    const upd = await withUserScope(A.userId, (tx) =>
      tx.update(tenantMembers).set({ role: "owner" }).where(eq(tenantMembers.userId, A.userId)).returning({ u: tenantMembers.userId }),
    );
    expect(upd).toEqual([]);
    // Cannot plant a session for another user.
    expect(
      await denied(
        withUserScope(A.userId, (tx) =>
          tx.execute(sql`INSERT INTO auth_devices (user_id, tenant_id, refresh_token_hash, expires_at)
                         VALUES (${B.userId}, ${B.tenantId}, ${hash(randomUUID())}, now() + interval '1 day')`),
        ),
      ),
    ).toBe("42501");
  });

  it("token scope: exactly the device whose refresh hash is presented", async () => {
    const hit = (await withTokenLookup(A.refreshHash, (tx) => tx.execute(sql`SELECT user_id FROM auth_devices`))) as unknown as Array<{ user_id: string }>;
    expect(hit.map((r) => r.user_id)).toEqual([A.userId]);
    const miss = (await withTokenLookup(hash("nope"), (tx) => tx.execute(sql`SELECT 1 FROM auth_devices`))) as unknown as unknown[];
    expect(miss).toEqual([]);
    expect(await withTokenLookup(A.refreshHash, (tx) => tx.select().from(tenants))).toEqual([]);
  });

  it("token scope: a pay-link token shows only its own tenant", async () => {
    const tokenHash = hash(randomUUID());
    await withTenant(B.tenantId, (tx) =>
      tx.insert(billingPayLinks).values({ tenantId: B.tenantId, tokenHash, reason: "test", expiresAt: new Date(Date.now() + 86_400_000) }),
    );
    const rows = await withTokenLookup(tokenHash, (tx) => tx.select({ id: tenants.id }).from(tenants));
    expect(rows.map((r) => r.id)).toEqual([B.tenantId]);
  });

  it("tenant directory: lists tenants, writes nothing, shows no members or devices", async () => {
    const ids = await withTenantDirectory((tx) => tx.select({ id: tenants.id }).from(tenants));
    expect(ids.map((r) => r.id)).toEqual(expect.arrayContaining([A.tenantId, B.tenantId]));
    const upd = await withTenantDirectory((tx) =>
      tx.update(tenants).set({ name: "dir-hijack" }).where(eq(tenants.id, A.tenantId)).returning({ id: tenants.id }),
    );
    expect(upd).toEqual([]);
    expect(await withTenantDirectory((tx) => tx.select().from(tenantMembers))).toEqual([]);
    expect(await count(withTenantDirectory((tx) => tx.execute(sql`SELECT count(*)::int AS n FROM auth_devices`)))).toBe(0);
  });

  it("boolean checks answer across tenants without exposing rows", async () => {
    expect(await isTenantSlugTaken(A.slug)).toBe(true);
    expect(await isTenantSlugTaken(`pts-free-${tag()}`)).toBe(false);
    expect(await isAuthInstallSeen(B.installId)).toBe(true);
    expect(await isAuthInstallSeen(`never-${randomUUID()}`)).toBe(false);
  });
});

describe.skipIf(!hasTestDb)("SEC-19 residual: app role column privileges", () => {
  it("cannot touch suspension / demo flags or delete a subscription, even in its own tenant", async () => {
    expect(await denied(withTenant(A.tenantId, (tx) => tx.update(tenants).set({ suspendedAt: null }).where(eq(tenants.id, A.tenantId))))).toBe("42501");
    expect(await denied(withTenant(A.tenantId, (tx) => tx.update(tenants).set({ isDemo: true }).where(eq(tenants.id, A.tenantId))))).toBe("42501");
    expect(
      await denied(withTenant(A.tenantId, (tx) => tx.update(subscriptions).set({ trialEndsAt: new Date(Date.now() + 9e11) }).where(eq(subscriptions.tenantId, A.tenantId)))),
    ).toBe("42501");
    expect(await denied(withTenant(A.tenantId, (tx) => tx.delete(subscriptions).where(eq(subscriptions.tenantId, A.tenantId))))).toBe("42501");
  });

  it("the columns app flows write stay writable", async () => {
    expect(await denied(withTenant(A.tenantId, (tx) => tx.update(tenants).set({ name: "PTS A" }).where(eq(tenants.id, A.tenantId))))).toBe("ok");
    expect(
      await denied(withTenant(A.tenantId, (tx) => tx.update(subscriptions).set({ status: "trialing", updatedAt: new Date() }).where(eq(subscriptions.tenantId, A.tenantId)))),
    ).toBe("ok");
  });
});
