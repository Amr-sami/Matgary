/**
 * SEC-11 / SEC-13 / SEC-28 — team, onboarding and push-token authorization,
 * through the REAL route handlers with REAL bearer sessions (real Postgres +
 * Redis; the bearer path authorizes from the live DB context).
 *
 * SEC-11 rule set (documented in lib/repo/team.ts): only the owner changes
 * permissions or resets passwords; a non-owner manager only touches members
 * it strictly out-ranks (never itself, never a manage_team holder, never an
 * admin-level account) and only creates staff with permissions it holds
 * (never manage_team / manage_payroll / owner-granted); compensation needs
 * manage_payroll.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

process.env.AUTH_SECRET ??= "team-authz-test-secret";

const H = vi.hoisted(() => ({ headers: {} as Record<string, string> }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(H.headers),
  cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
}));
vi.mock("next-auth", () => ({
  default: () => ({ handlers: {}, signIn: async () => {}, signOut: async () => {}, auth: async () => null }),
}));
vi.mock("next-auth/providers/credentials", () => ({ default: (c: unknown) => c }));
vi.mock("@auth/drizzle-adapter", () => ({ DrizzleAdapter: () => ({}) }));

const { redis } = await import("@/lib/redis");
const F = await import("./_auth-fixtures");
const { wipeOwnRateLimitKeys } = await import("./_rl-cleanup");
const memberRoute = await import("@/app/api/team/[userId]/route");
const teamRoute = await import("@/app/api/team/route");
const pwdRoute = await import("@/app/api/team/[userId]/password/route");
const compRoute = await import("@/app/api/team/[userId]/compensation/route");
const testLoginRoute = await import("@/app/api/team/test-login/route");
const onboardingRoute = await import("@/app/api/v1/onboarding/complete/route");
const pushRoute = await import("@/app/api/v1/devices/push-token/route");

let fx: Awaited<ReturnType<typeof F.makeTenant>>;
let owner: Awaited<ReturnType<typeof F.nativeSession>>;
let manager: { userId: string; email: string };
let managerS: Awaited<ReturnType<typeof F.nativeSession>>;
let peerAdmin: { userId: string; email: string };
let cashier: { userId: string; email: string };
let payroll: { userId: string; email: string };
let payrollS: Awaited<ReturnType<typeof F.nativeSession>>;

const MANAGER_PERMS = ["manage_team", "record_sales", "view_sales", "view_customers"] as const;

beforeAll(async () => {
  if (!redis) throw new Error("needs Redis");
  fx = await F.makeTenant("authz");
  manager = await F.makeStaff(fx, [...MANAGER_PERMS]);
  peerAdmin = await F.makeStaff(fx, ["manage_team", "record_sales", "view_financials"]);
  cashier = await F.makeStaff(fx, ["record_sales", "view_sales"]);
  payroll = await F.makeStaff(fx, ["manage_payroll", "view_sales"]);
  owner = await F.nativeSession(fx.ownerId);
  managerS = await F.nativeSession(manager.userId);
  payrollS = await F.nativeSession(payroll.userId);
}, 120_000);

afterAll(async () => {
  await F.dropTenant(fx.tenantId);
}, 60_000);

beforeEach(async () => {
  // Only this suite's own buckets (never other processes' state).
  await wipeOwnRateLimitKeys([
    fx.slug,
    fx.tenantId,
    fx.ownerId,
    ...[manager, peerAdmin, cashier, payroll].map((s) => s?.userId),
  ]);
});

function as(bearer: string, method: string) {
  H.headers = { authorization: bearer, "x-matgary-method": method };
}

function jsonReq(url: string, method: string, body?: unknown) {
  return new Request(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  }) as never;
}

const params = (userId: string) => ({ params: Promise.resolve({ userId }) });

async function patchMember(bearer: string, userId: string, body: unknown) {
  as(bearer, "PATCH");
  return memberRoute.PATCH(jsonReq(`/api/team/${userId}`, "PATCH", body), params(userId));
}

describe("SEC-11 — manage_team is no longer a master key", () => {
  it("a manager cannot grant itself permissions (self-edit) → 403", async () => {
    const r = await patchMember(managerS.bearer, manager.userId, {
      permissions: [...MANAGER_PERMS, "manage_payroll", "view_activity_log"],
    });
    expect(r.status).toBe(403);
  });

  it("a manager cannot change a cashier's permissions (owner-only) → 403", async () => {
    const r = await patchMember(managerS.bearer, cashier.userId, {
      permissions: ["record_sales", "view_sales", "view_customers"],
    });
    expect(r.status).toBe(403);
    expect((await r.json()).error).toBe("OWNER_ONLY_PERMISSIONS");
  });

  it("a manager may still edit a cashier's profile (permissions resent unchanged)", async () => {
    const r = await patchMember(managerS.bearer, cashier.userId, {
      displayName: "Renamed Cashier",
      permissions: ["view_sales", "record_sales"],
    });
    expect(r.status).toBe(200);
  });

  it("a manager cannot touch an admin-level peer (edit, remove, reset)", async () => {
    expect((await patchMember(managerS.bearer, peerAdmin.userId, { displayName: "x" })).status).toBe(403);
    as(managerS.bearer, "DELETE");
    const del = await memberRoute.DELETE(jsonReq(`/api/team/${peerAdmin.userId}`, "DELETE"), params(peerAdmin.userId));
    expect(del.status).toBe(403);
    as(managerS.bearer, "POST");
    const reset = await pwdRoute.POST(
      jsonReq(`/api/team/${peerAdmin.userId}/password`, "POST", { newPassword: "Taken-Over-123" }),
      params(peerAdmin.userId),
    );
    expect(reset.status).toBe(403);
  });

  it("only the owner resets a staff password (even a cashier's)", async () => {
    as(managerS.bearer, "POST");
    const byManager = await pwdRoute.POST(
      jsonReq(`/api/team/${cashier.userId}/password`, "POST", { newPassword: "Manager-Set-123" }),
      params(cashier.userId),
    );
    expect(byManager.status).toBe(403);
    as(owner.bearer, "POST");
    const byOwner = await pwdRoute.POST(
      jsonReq(`/api/team/${cashier.userId}/password`, "POST", { newPassword: "Owner-Set-1234" }),
      params(cashier.userId),
    );
    expect(byOwner.status).toBe(200);
  });

  it("the owner can still change permissions", async () => {
    const r = await patchMember(owner.bearer, cashier.userId, {
      permissions: ["record_sales", "view_sales", "view_customers"],
    });
    expect(r.status).toBe(200);
  });

  it("a manager cannot mint an account more powerful than itself", async () => {
    as(managerS.bearer, "POST");
    const make = (permissions: string[]) =>
      teamRoute.POST(
        jsonReq("/api/team", "POST", {
          username: `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
          displayName: "New",
          password: "New-Staff-123",
          permissions,
          branchId: fx.branchId,
        }),
      );
    expect((await make(["manage_team"])).status).toBe(403);
    expect((await make(["view_financials"])).status).toBe(403); // not held by the manager
    expect((await make(["override_price"])).status).toBe(403); // owner-granted
    expect((await make(["record_sales", "view_sales"])).status).toBe(201);
  });

  it("test-login is not a password oracle against the owner or a peer", async () => {
    as(managerS.bearer, "POST");
    const probe = async (email: string) =>
      (await testLoginRoute.POST(jsonReq("/api/team/test-login", "POST", { email, password: F.PASSWORD }))).json();
    expect((await probe(fx.ownerEmail)).reason).toBe("no_such_employee");
    expect((await probe(peerAdmin.email)).reason).toBe("no_such_employee");
  });

  it("staff photo paths must be this tenant's team uploads", async () => {
    const r = await patchMember(owner.bearer, cashier.userId, {
      profilePhotoPath: `${fx.tenantId}/products/whatever.jpg`,
    });
    expect(r.status).toBe(409);
  });
});

describe("SEC-11 / A2-07 — compensation is payroll data", () => {
  it("manage_team alone: 403 on read and write", async () => {
    as(managerS.bearer, "GET");
    expect((await compRoute.GET(jsonReq("/x", "GET"), params(cashier.userId))).status).toBe(403);
    as(managerS.bearer, "POST");
    const w = await compRoute.POST(
      jsonReq("/x", "POST", { payType: "fixed", baseSalaryMonthly: 9000 }),
      params(cashier.userId),
    );
    expect(w.status).toBe(403);
  });

  it("manage_payroll reads; cannot set its own salary; foreign user ids are 404", async () => {
    as(payrollS.bearer, "GET");
    expect((await compRoute.GET(jsonReq("/x", "GET"), params(cashier.userId))).status).toBe(200);
    as(payrollS.bearer, "POST");
    const self = await compRoute.POST(
      jsonReq("/x", "POST", { payType: "fixed", baseSalaryMonthly: 99999 }),
      params(payroll.userId),
    );
    expect(self.status).toBe(403);
    as(payrollS.bearer, "GET");
    expect(
      (await compRoute.GET(jsonReq("/x", "GET"), params("99999999-9999-4999-8999-999999999999"))).status,
    ).toBe(404);
  });
});

describe("SEC-13 — onboarding completion is owner-only and one-shot", () => {
  const body = { shopName: "Pwned", shopPhone: "", preset: "blank" };

  it("a cashier gets 403 and nothing changes", async () => {
    const c = await F.nativeSession(cashier.userId);
    as(c.bearer, "POST");
    const r = await onboardingRoute.POST(jsonReq("/api/v1/onboarding/complete", "POST", body));
    expect(r.status).toBe(403);
  });

  it("the owner completes once; a replay is 409 ALREADY_COMPLETED and the name stays", async () => {
    as(owner.bearer, "POST");
    const first = await onboardingRoute.POST(
      jsonReq("/api/v1/onboarding/complete", "POST", { ...body, shopName: "Real Store" }),
    );
    expect(first.status).toBe(200);
    as(owner.bearer, "POST");
    const again = await onboardingRoute.POST(jsonReq("/api/v1/onboarding/complete", "POST", body));
    expect(again.status).toBe(409);
    expect((await again.json()).error).toBe("ALREADY_COMPLETED");
    const { withTenant } = await import("@/lib/db");
    const [row] = await F.rows<{ shop_name: string }>(
      withTenant(fx.tenantId, (tx) =>
        tx.execute(sql`SELECT shop_name FROM shop_settings WHERE tenant_id = ${fx.tenantId}`),
      ),
    );
    expect(row.shop_name).toBe("Real Store");
  });
});

describe("SEC-28 — a push token cannot be taken over by another account", () => {
  const TOKEN = `ExponentPushToken[authz-${Date.now()}]`;
  async function tokenOwner() {
    const { withTenant } = await import("@/lib/db");
    const [row] = await F.rows<{ user_id: string }>(
      withTenant(fx.tenantId, (tx) =>
        tx.execute(sql`SELECT user_id::text AS user_id FROM push_tokens WHERE expo_token = ${TOKEN}`),
      ),
    );
    return row;
  }
  async function register(bearer: string) {
    as(bearer, "POST");
    return pushRoute.POST(jsonReq("/api/v1/devices/push-token", "POST", { token: TOKEN, platform: "ios" }));
  }

  it("owner registers; another user on another install is refused (409); the owner keeps it", async () => {
    expect((await register(owner.bearer)).status).toBe(200);
    expect((await register(managerS.bearer)).status).toBe(409);
    expect((await tokenOwner()).user_id).toBe(fx.ownerId);
  });

  it("the same physical install (shared tablet) may hand it over", async () => {
    const [d] = await F.rows<{ install_id: string }>(
      (await import("@/lib/db")).withTenant(fx.tenantId, (tx) => tx.execute(sql`SELECT install_id FROM auth_devices WHERE id = ${owner.deviceId}`)),
    );
    // The holder (owner.deviceId) is still signed in on that install.
    const sameInstall = await F.nativeSession(payroll.userId, d.install_id);
    // L-A3 — not while the holder is still signed in there (the install id
    // is client-chosen; a spoofed one must not take it over)…
    expect((await register(sameInstall.bearer)).status).toBe(409);
    expect((await tokenOwner()).user_id).toBe(fx.ownerId);
    // …only once they signed out on that install.
    await (await import("@/lib/db")).withTenant(fx.tenantId, (tx) => tx.execute(sql`
      UPDATE auth_devices SET revoked_at = now(), revoked_reason = 'logout'
       WHERE user_id = ${fx.ownerId} AND install_id = ${d.install_id} AND revoked_at IS NULL
    `));
    expect((await register(sameInstall.bearer)).status).toBe(200);
    expect((await tokenOwner()).user_id).toBe(payroll.userId);
  });
});
