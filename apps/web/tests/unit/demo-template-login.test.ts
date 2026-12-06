/**
 * M-6 — nobody signs in to the demo TEMPLATE tenant.
 *
 * The template (is_demo AND demo_template_id IS NULL) is copied into every
 * demo visitor's clone; its owner used to have a password committed in the
 * seed. Both password paths now refuse a template member with the same
 * generic failure as a wrong password, while a demo CLONE's owner (the
 * visitor flow) still signs in. The seed no longer carries a value.
 * Real Postgres + Redis.
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

process.env.AUTH_SECRET ??= "demo-template-login-secret";

const H = vi.hoisted(() => ({
  headers: {} as Record<string, string>,
  cfg: null as null | { providers: Array<{ authorize: (raw: unknown, req: unknown) => Promise<unknown> }> },
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(H.headers),
  cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
}));
vi.mock("next-auth", () => ({
  default: (cfg: typeof H.cfg) => {
    H.cfg = cfg;
    return { handlers: {}, signIn: async () => {}, signOut: async () => {}, auth: async () => null };
  },
}));
vi.mock("next-auth/providers/credentials", () => ({ default: (c: unknown) => c }));
vi.mock("@auth/drizzle-adapter", () => ({ DrizzleAdapter: () => ({}) }));

const { getAdminDb } = await import("@/lib/admin/db");
const { redis } = await import("@/lib/redis");
await import("@/lib/auth");
const { isDemoTemplateMember } = await import("@/lib/auth-demo-template");
const nativeLogin = await import("@/app/api/v1/auth/login/route");
const F = await import("./_auth-fixtures");
const { wipeOwnRateLimitKeys } = await import("./_rl-cleanup");

let template: Awaited<ReturnType<typeof F.makeTenant>>;
let clone: Awaited<ReturnType<typeof F.makeTenant>>;

beforeAll(async () => {
  if (!redis) throw new Error("needs Redis");
  template = await F.makeTenant("dtpl");
  clone = await F.makeTenant("dcln");
  const adb = getAdminDb();
  await adb.execute(sql`UPDATE tenants SET is_demo = true, demo_template_id = NULL WHERE id = ${template.tenantId}`);
  await adb.execute(
    sql`UPDATE tenants SET is_demo = true, demo_template_id = ${template.tenantId} WHERE id = ${clone.tenantId}`,
  );
}, 60_000);

afterAll(async () => {
  await wipeOwnRateLimitKeys([template?.slug, clone?.slug, template?.ownerId, clone?.ownerId]);
  await F.dropTenant(clone.tenantId);
  await F.dropTenant(template.tenantId);
}, 60_000);

function native(identifier: string, password: string) {
  H.headers = { "x-forwarded-for": "10.31.0.1" };
  return nativeLogin.POST(
    new Request("http://localhost/api/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "10.31.0.1" },
      body: JSON.stringify({ identifier, password }),
    }),
  );
}

describe("M-6 — demo template sign-in is refused", () => {
  it("isDemoTemplateMember: template owner yes, clone owner no", async () => {
    expect(await isDemoTemplateMember(template.ownerId)).toBe(true);
    expect(await isDemoTemplateMember(clone.ownerId)).toBe(false);
  });

  it("native login: right password for the template owner → generic 401; clone owner → 200", async () => {
    const t = await native(template.ownerEmail, F.PASSWORD);
    expect(t.status).toBe(401);
    expect(await t.json()).toEqual({ error: "INVALID_CREDENTIALS" });
    expect((await native(clone.ownerEmail, F.PASSWORD)).status).toBe(200);
  });

  it("web credentials authorize(): template owner → null; clone owner → user", async () => {
    const authorize = H.cfg!.providers[0]!.authorize;
    const req = new Request("http://localhost/api/auth/callback/credentials", {
      headers: { "x-forwarded-for": "10.31.0.2" },
    });
    expect(await authorize({ email: template.ownerEmail, password: F.PASSWORD }, req)).toBeNull();
    const ok = (await authorize({ email: clone.ownerEmail, password: F.PASSWORD }, req)) as { id: string } | null;
    expect(ok?.id).toBe(clone.ownerId);
  });

  it("the seed carries no password value and rotates the template owner's hash every run", () => {
    const src = readFileSync(new URL("../../scripts/seed-demo-template.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/TEMPLATE_PASSWORD\s*=\s*["'`]/);
    expect(src).toContain('randomBytes(32).toString("base64url")');
    expect(src).toContain('process.env.NODE_ENV === "production"');
    expect(src).toMatch(/tokenVersion: sql`\$\{users\.tokenVersion\} \+ 1`/);
  });
});
