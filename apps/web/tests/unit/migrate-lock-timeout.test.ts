/**
 * L-B1 — the migrator runs with lock_timeout and retries on lock failure, so
 * a migration batch that needs ACCESS EXCLUSIVE locks fails fast (and rolls
 * back whole) instead of queueing live traffic behind it.
 */
import postgres from "postgres";
import { describe, expect, it } from "vitest";

import { isRetryableLockError, migrationLockSettings } from "@/lib/db/migrate";

const url = process.env.DATABASE_URL ?? "";
const hasTestDb = /test/i.test(url);

describe("migrationLockSettings", () => {
  it("defaults to a 5 s lock_timeout, no statement timeout, 6 retries", () => {
    expect(migrationLockSettings({} as NodeJS.ProcessEnv)).toEqual({
      lockTimeoutMs: 5000, statementTimeoutMs: 0, retries: 6, backoffMs: 5000,
    });
  });
  it("reads overrides and ignores junk", () => {
    const s = migrationLockSettings({ MIGRATION_LOCK_TIMEOUT_MS: "2000", MIGRATION_LOCK_RETRIES: "x", MIGRATION_STATEMENT_TIMEOUT_MS: "-1" } as unknown as NodeJS.ProcessEnv);
    expect(s.lockTimeoutMs).toBe(2000);
    expect(s.retries).toBe(6);
    expect(s.statementTimeoutMs).toBe(0);
  });
  it("retries only lock_not_available / deadlock", () => {
    expect(isRetryableLockError({ code: "55P03" })).toBe(true);
    expect(isRetryableLockError({ cause: { code: "40P01" } })).toBe(true);
    expect(isRetryableLockError({ code: "42P01" })).toBe(false);
    expect(isRetryableLockError(new Error("x"))).toBe(false);
  });
});

describe.skipIf(!hasTestDb)("lock_timeout on a migrator-style connection", () => {
  it("a DDL lock request behind a busy table fails with 55P03 within the timeout", async () => {
    const holder = postgres(url, { max: 1, onnotice: () => {} });
    const migrator = postgres(url, { max: 1, onnotice: () => {}, connection: { lock_timeout: 300 } });
    try {
      await holder.unsafe("CREATE TABLE IF NOT EXISTS lb1_lock_probe (id int)");
      const reserved = await holder.reserve();
      await reserved.unsafe("BEGIN");
      await reserved.unsafe("LOCK TABLE lb1_lock_probe IN ACCESS SHARE MODE");
      const t0 = Date.now();
      const err = await migrator.unsafe("ALTER TABLE lb1_lock_probe ADD COLUMN IF NOT EXISTS x int").then(() => null, (e) => e);
      expect((err as { code?: string })?.code).toBe("55P03");
      expect(Date.now() - t0).toBeLessThan(5000);
      await reserved.unsafe("ROLLBACK");
      reserved.release();
    } finally {
      await holder.unsafe("DROP TABLE IF EXISTS lb1_lock_probe");
      await holder.end();
      await migrator.end();
    }
  });
});
