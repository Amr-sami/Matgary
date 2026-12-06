import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import * as schema from "./schema";

// Application traffic uses the NOSUPERUSER, NOBYPASSRLS role (matgary_app)
// so RLS is enforced. Migrations (lib/db/migrate.ts) use DATABASE_URL.
//
// SEC-19: this used to fall back silently to DATABASE_URL — the superuser —
// which voids every RLS policy with no error. It now fails closed. A local
// script that really wants the owner role must opt in explicitly with
// ALLOW_SUPERUSER_DB_FALLBACK=1, which is ignored in production.
export function resolveRuntimeDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  if (env.APP_DATABASE_URL) return env.APP_DATABASE_URL;
  if (env.NODE_ENV !== "production" && env.ALLOW_SUPERUSER_DB_FALLBACK === "1" && env.DATABASE_URL) {
    console.warn(
      "[db] APP_DATABASE_URL is not set — using DATABASE_URL (ALLOW_SUPERUSER_DB_FALLBACK=1). " +
        "Row-level security is NOT enforced on this connection.",
    );
    return env.DATABASE_URL;
  }
  throw new Error(
    "APP_DATABASE_URL is not set. The app must connect as the NOBYPASSRLS role (matgary_app); " +
      "refusing to fall back to the superuser DATABASE_URL" +
      (env.NODE_ENV === "production" ? "." : " (set ALLOW_SUPERUSER_DB_FALLBACK=1 for a local one-off script)."),
  );
}

const RUNTIME_URL = resolveRuntimeDatabaseUrl();

// Single global pool. In Next dev, this module hot-reloads — keep one instance
// on globalThis to avoid leaking connections.
const globalForPostgres = globalThis as unknown as {
  __pg?: ReturnType<typeof postgres>;
};

const client =
  globalForPostgres.__pg ??
  postgres(RUNTIME_URL, {
    max: 10,
    idle_timeout: 20,
  });

if (process.env.NODE_ENV !== "production") {
  globalForPostgres.__pg = client;
}

export const db = drizzle(client, { schema });
export { schema };
export type Db = typeof db;

// ─────────────────────────────────────────────────────────────────────────────
// Tenant scoping helper.
//
// Opens a transaction, sets `app.tenant_id` for the duration of the tx so that
// any RLS policy reading `current_setting('app.tenant_id', true)` sees it,
// then runs the caller's work inside that tx.
//
// Use this for any data access that should be scoped to one tenant. Application
// code is still expected to filter by tenant_id explicitly — RLS is the safety
// net, not the primary mechanism.
// ─────────────────────────────────────────────────────────────────────────────
export async function withTenant<T>(
  tenantId: string,
  fn: (tx: Parameters<Parameters<Db["transaction"]>[0]>[0]) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
    return fn(tx);
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Pre-tenant lookup by a secret token's hash.
//
// A few tenant-owned tables are looked up by a bearer secret BEFORE the
// tenant is known: collection_ingest_devices (ingest token) and
// billing_pay_links (pay-by-link token). Both are FORCE-RLS (migration 0082)
// with a SELECT policy that admits a row when its tenant matches
// app.tenant_id OR its token_hash equals app.token_hash. This helper sets
// only the latter, transaction-locally, so the lookup sees exactly the one
// row whose secret the caller holds and nothing else. Writes still need
// withTenant.
// ─────────────────────────────────────────────────────────────────────────────
export async function withTokenLookup<T>(
  tokenHash: string,
  fn: (tx: Parameters<Parameters<Db["transaction"]>[0]>[0]) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.token_hash', ${tokenHash}, true)`);
    return fn(tx);
  });
}
