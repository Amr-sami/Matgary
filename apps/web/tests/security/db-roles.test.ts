/**
 * SEC-19 — database privileges.
 *  - The runtime pool fails closed without APP_DATABASE_URL (no silent
 *    superuser fallback); the explicit dev opt-in is ignored in production.
 *  - migrate.ts refuses a missing / default / weak admin-role password in
 *    production.
 *  - The app role cannot touch platform-admin tables and can only read plans
 *    and broadcasts (policy re-applied here exactly as migrate.ts does,
 *    because the test-DB bootstrap re-grants DML on every table after
 *    migrating).
 *  - The runtime connection is neither superuser nor BYPASSRLS.
 */
import postgres from "postgres";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db, resolveRuntimeDatabaseUrl } from "@/lib/db";
import { ROLE_PRIVILEGE_SQL, resolveAdminDbPassword } from "@/lib/db/role-config";

const env = (e: Record<string, string>) => e as unknown as NodeJS.ProcessEnv;

describe("resolveRuntimeDatabaseUrl (lib/db)", () => {
  const APP = "postgres://matgary_app:x@h/db";
  const SU = "postgres://matgary:x@h/db";
  it("uses APP_DATABASE_URL", () => {
    expect(resolveRuntimeDatabaseUrl(env({ APP_DATABASE_URL: APP, DATABASE_URL: SU }))).toBe(APP);
  });
  it("throws without APP_DATABASE_URL instead of falling back to the superuser", () => {
    expect(() => resolveRuntimeDatabaseUrl(env({ DATABASE_URL: SU, NODE_ENV: "development" }))).toThrow(/APP_DATABASE_URL/);
    expect(() => resolveRuntimeDatabaseUrl(env({ DATABASE_URL: SU, NODE_ENV: "production" }))).toThrow(/APP_DATABASE_URL/);
  });
  it("allows the superuser only with the explicit dev opt-in, never in production", () => {
    expect(
      resolveRuntimeDatabaseUrl(env({ DATABASE_URL: SU, NODE_ENV: "development", ALLOW_SUPERUSER_DB_FALLBACK: "1" })),
    ).toBe(SU);
    expect(() =>
      resolveRuntimeDatabaseUrl(env({ DATABASE_URL: SU, NODE_ENV: "production", ALLOW_SUPERUSER_DB_FALLBACK: "1" })),
    ).toThrow(/APP_DATABASE_URL/);
  });
});

describe("resolveAdminDbPassword (migrate.ts)", () => {
  it("production requires a real password", () => {
    expect(() => resolveAdminDbPassword(env({ NODE_ENV: "production" }))).toThrow(/ADMIN_DB_PASSWORD/);
    expect(() => resolveAdminDbPassword(env({ NODE_ENV: "production", ADMIN_DB_PASSWORD: "matgary_admin" }))).toThrow();
    expect(() => resolveAdminDbPassword(env({ NODE_ENV: "production", ADMIN_DB_PASSWORD: "short" }))).toThrow();
    expect(resolveAdminDbPassword(env({ NODE_ENV: "production", ADMIN_DB_PASSWORD: "a-long-random-secret-value" }))).toBe(
      "a-long-random-secret-value",
    );
  });
  it("dev keeps the local convenience default", () => {
    expect(resolveAdminDbPassword(env({ NODE_ENV: "development" }))).toBe("matgary_admin");
  });
});

const url = process.env.DATABASE_URL ?? "";
const hasTestDb = /test/i.test(url);

describe.skipIf(!hasTestDb)("app role privileges (live test DB)", () => {
  const su = hasTestDb ? postgres(url, { max: 1, onnotice: () => {} }) : (null as unknown as ReturnType<typeof postgres>);
  beforeAll(async () => {
    for (const stmt of ROLE_PRIVILEGE_SQL) await su.unsafe(stmt);
  });
  afterAll(async () => {
    await su.end();
  });

  it("matgary_app has no privilege on platform-admin tables and read-only on plans / broadcasts", async () => {
    const rows = await su<{ t: string; p: string; has: boolean }[]>`
      SELECT t, p, has_table_privilege('matgary_app', t, p) AS has
        FROM unnest(array['admins','admin_sessions','admin_password_history','admin_audit_log','it_renewals']) t,
             unnest(array['SELECT','INSERT','UPDATE','DELETE']) p`;
    expect(rows.filter((r) => r.has)).toEqual([]);
    const plans = await su<{ t: string; p: string; has: boolean }[]>`
      SELECT t, p, has_table_privilege('matgary_app', t, p) AS has
        FROM unnest(array['platform_plans','platform_broadcasts']) t, unnest(array['SELECT','INSERT','UPDATE','DELETE']) p`;
    expect(plans.filter((r) => r.has).map((r) => `${r.t}.${r.p}`).sort()).toEqual(["platform_broadcasts.SELECT", "platform_plans.SELECT"]);
    const [audit] = await su<{ ins: boolean; upd: boolean; del: boolean }[]>`
      SELECT has_table_privilege('matgary_admin','admin_audit_log','INSERT') AS ins,
             has_table_privilege('matgary_admin','admin_audit_log','UPDATE') AS upd,
             has_table_privilege('matgary_admin','admin_audit_log','DELETE') AS del`;
    expect(audit).toEqual({ ins: true, upd: false, del: false });
  });

  it("SEC-19 residual: tenants/subscriptions UPDATE is column-level; sale_exceptions stays append-only after a blanket re-GRANT", async () => {
    // Simulate a restore / init script re-running the blanket grant, then the
    // role policy that migrate.ts re-applies after every run.
    await su.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON tenants, subscriptions, sale_exceptions TO matgary_app`);
    for (const stmt of ROLE_PRIVILEGE_SQL) await su.unsafe(stmt);
    const cols = await su<{ t: string; c: string; has: boolean }[]>`
      SELECT t, c, has_column_privilege('matgary_app', t, c, 'UPDATE') AS has
        FROM (VALUES ('tenants','name'),('tenants','slug'),('tenants','deletion_scheduled_at'),
                     ('tenants','suspended_at'),('tenants','suspended_reason'),('tenants','is_demo'),
                     ('tenants','demo_template_id'),('subscriptions','status'),('subscriptions','current_period_ends_at'),
                     ('subscriptions','trial_ends_at'),('subscriptions','paymob_customer_id')) v(t, c)`;
    expect(cols.filter((r) => r.has).map((r) => `${r.t}.${r.c}`).sort()).toEqual([
      "subscriptions.current_period_ends_at",
      "subscriptions.status",
      "tenants.deletion_scheduled_at",
      "tenants.name",
      "tenants.slug",
    ]);
    const [p] = await su<{ subdel: boolean; tins: boolean; tdel: boolean; seupd: boolean; sedel: boolean; seins: boolean }[]>`
      SELECT has_table_privilege('matgary_app','subscriptions','DELETE') AS subdel,
             has_table_privilege('matgary_app','tenants','INSERT') AS tins,
             has_table_privilege('matgary_app','tenants','DELETE') AS tdel,
             has_table_privilege('matgary_app','sale_exceptions','UPDATE') AS seupd,
             has_table_privilege('matgary_app','sale_exceptions','DELETE') AS sedel,
             has_table_privilege('matgary_app','sale_exceptions','INSERT') AS seins`;
    expect(p).toEqual({ subdel: false, tins: true, tdel: true, seupd: false, sedel: false, seins: true });
  });

  it("the runtime pool is matgary_app, not superuser or BYPASSRLS, and cannot write admins", async () => {
    const [r] = (await db.execute(
      sql`select current_user as u, rolsuper as su, rolbypassrls as by from pg_roles where rolname = current_user`,
    )) as unknown as Array<{ u: string; su: boolean; by: boolean }>;
    expect(r).toEqual({ u: "matgary_app", su: false, by: false });
    await expect(db.execute(sql`update admins set display_name = display_name`)).rejects.toThrow();
    await expect(db.execute(sql`delete from admin_audit_log where false`)).rejects.toThrow();
  });
});
