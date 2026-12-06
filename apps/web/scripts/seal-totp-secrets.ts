// Operator one-off: seal every plaintext TOTP secret in users / admins
// (lib/totp-seal-backfill.ts). Run on the server, with the production env:
//
//   npx tsx --tsconfig tsconfig.scripts.json scripts/seal-totp-secrets.ts --dry-run
//   npx tsx --tsconfig tsconfig.scripts.json scripts/seal-totp-secrets.ts
//
// Needs SECRET_KEY (the sealing key is derived from it in this process; it is
// never sent to the database) and DATABASE_URL (the migrator role, which can
// write both tables). Prints counts only — never ids or secret material.
// Idempotent; safe while the app is serving traffic.

import "dotenv/config";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { sealLegacyTotpSecrets } from "@/lib/totp-seal-backfill";

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  if (!process.env.SECRET_KEY) throw new Error("SECRET_KEY is not set");
  const dryRun = process.argv.includes("--dry-run");
  const client = postgres(url, { max: 1 });
  try {
    const db = drizzle(client);
    const reports = await sealLegacyTotpSecrets({ usersDb: db, adminsDb: db, dryRun });
    for (const r of reports) {
      console.log(
        `[seal-totp] ${r.table}: plaintext=${r.legacy} sealed=${r.sealed} skipped(changed concurrently)=${r.skipped}${dryRun ? " (dry run)" : ""}`,
      );
    }
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("[seal-totp] failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
