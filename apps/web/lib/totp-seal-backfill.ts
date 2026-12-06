import { sql, type SQL } from "drizzle-orm";

import { isLegacyTotpSecret, openTotpSecret, sealTotpSecret } from "@/lib/totp-secret";

// Info item "TOTP secrets are sealed lazily" — a one-off backfill.
//
// lib/totp-secret.ts seals a legacy plaintext secret only when its owner next
// signs in, so dormant accounts keep a plaintext shared secret in the DB and
// every backup. This seals all of them now, in the application (the key is
// derived from SECRET_KEY here and never reaches SQL).
//
// Safe to re-run and safe alongside live traffic: rows already sealed are
// skipped, and each UPDATE is conditional on the stored value being the exact
// plaintext that was read (a concurrent sign-in that sealed or replaced it in
// between wins, and the row is counted as skipped). Each sealed value is
// opened again and compared before it is written.

export interface SealExecutor {
  execute(query: SQL): Promise<unknown>;
}

export interface SealReport {
  table: "users" | "admins";
  legacy: number;
  sealed: number;
  skipped: number;
}

function rowsOf<T>(r: unknown): T[] {
  return (Array.isArray(r) ? r : ((r as { rows?: T[] }).rows ?? [])) as T[];
}

async function sealTable(
  exec: SealExecutor,
  table: "users" | "admins",
  dryRun: boolean,
): Promise<SealReport> {
  const t = sql.raw(`"${table}"`);
  // Sealed values carry the "v1:" prefix (lib/crypto.ts); the JS check below
  // is authoritative, the SQL filter only narrows the scan.
  const rows = rowsOf<{ id: string; totp_secret: string }>(
    await exec.execute(sql`
      SELECT id::text AS id, totp_secret FROM ${t}
       WHERE totp_secret IS NOT NULL AND totp_secret <> '' AND totp_secret NOT LIKE 'v1:%'
    `),
  );
  const report: SealReport = { table, legacy: 0, sealed: 0, skipped: 0 };
  for (const row of rows) {
    if (!isLegacyTotpSecret(row.totp_secret)) continue;
    report.legacy++;
    if (dryRun) continue;
    const sealed = sealTotpSecret(row.totp_secret);
    if (openTotpSecret(sealed) !== row.totp_secret) {
      throw new Error(`seal round-trip failed for ${table} row ${row.id}`);
    }
    const updated = rowsOf<{ id: string }>(
      await exec.execute(sql`
        UPDATE ${t} SET totp_secret = ${sealed}
         WHERE id = ${row.id}::uuid AND totp_secret = ${row.totp_secret}
        RETURNING id::text AS id
      `),
    );
    if (updated.length === 1) report.sealed++;
    else report.skipped++;
  }
  return report;
}

/** Seal every plaintext TOTP secret in users and admins. `admins` needs the
 *  admin (or migrator) connection: the app role has no access to it. */
export async function sealLegacyTotpSecrets(opts: {
  usersDb: SealExecutor;
  adminsDb: SealExecutor;
  dryRun?: boolean;
}): Promise<SealReport[]> {
  const dryRun = !!opts.dryRun;
  return [
    await sealTable(opts.usersDb, "users", dryRun),
    await sealTable(opts.adminsDb, "admins", dryRun),
  ];
}
