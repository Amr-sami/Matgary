import "dotenv/config";
import bcrypt from "bcryptjs";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { ROLE_PRIVILEGE_SQL, resolveAdminDbPassword } from "./role-config";

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is not set");
}

const BOOTSTRAP_EMAIL = process.env.BOOTSTRAP_ADMIN_EMAIL || "admin@matgary.com";

// The seeded super_admin's first password. `must_rotate` is set on the row,
// but that flag is only honoured by the /admin *page* components — the 28
// /api/admin/* routes accept the session regardless — so a well-known default
// is effectively a permanent backdoor into every tenant. Dev keeps the old
// convenience value; production must supply its own or migration aborts.
const BOOTSTRAP_PASSWORD =
  process.env.BOOTSTRAP_ADMIN_PASSWORD ||
  (process.env.NODE_ENV === "production"
    ? (() => {
        throw new Error(
          "BOOTSTRAP_ADMIN_PASSWORD must be set when NODE_ENV=production — " +
            "refusing to seed the platform super_admin with a default password.",
        );
      })()
    : "12345678");

// Three plan defaults seeded into platform_plans so /api/plans (Spec 04) has
// rows to return immediately after 0034 applies. lib/payments/plans.ts stays
// as the typed fallback the route reads when the DB is unreachable.
const PLAN_SEED = [
  {
    key: "trial",
    label_ar: "تجربة مجانية",
    label_en: "Free trial",
    tagline_ar: "كل المميزات لمدة 30 يوم",
    tagline_en: "All features for 30 days",
    monthly_egp: 0,
    purchasable: false,
    features_ar: [
      "كل ميزات الباقة الاحترافية",
      "بدون بطاقة ائتمان",
      "تتحول للباقة المختارة بعد انتهاء الفترة",
    ],
    features_en: [
      "All Professional plan features",
      "No credit card required",
      "Switches to the chosen plan when the trial ends",
    ],
    sort_order: 0,
  },
  {
    key: "professional",
    label_ar: "احترافي",
    label_en: "Professional",
    tagline_ar: "متجر واحد — كل ما يحتاجه عملك",
    tagline_en: "Single store — everything your business needs",
    monthly_egp: 299,
    // Retired by 0072 (period plans m1…lifetime replace it).
    purchasable: false,
    features_ar: [
      "نقطة بيع، مخزون، فواتير، تقارير",
      "إدارة الموظفين والصلاحيات",
      "حضور وانصراف بالموقع الجغرافي",
      "إرسال الفواتير عبر WhatsApp",
      "نسخ احتياطي يومي تلقائي",
      "دعم فني على WhatsApp",
    ],
    features_en: [
      "POS, inventory, invoices, reports",
      "Team and permissions management",
      "GPS-based attendance tracking",
      "Send invoices over WhatsApp",
      "Automatic daily backups",
      "WhatsApp support",
    ],
    sort_order: 10,
  },
  {
    key: "multi_branch",
    label_ar: "متعدد الفروع",
    label_en: "Multi-branch",
    tagline_ar: "قريباً — لإدارة أكثر من فرع",
    tagline_en: "Coming soon — to manage more than one store",
    monthly_egp: 0,
    purchasable: false,
    features_ar: [
      "كل مميزات الباقة الاحترافية",
      "إدارة عدة فروع من نفس الحساب",
      "تقارير موحَّدة بين الفروع",
      "تحويل المخزون بين الفروع",
    ],
    features_en: [
      "All Professional plan features",
      "Manage multiple branches from one account",
      "Unified cross-branch reports",
      "Transfer inventory between branches",
    ],
    sort_order: 20,
  },
] as const;

async function ensureAdminRole(sql: ReturnType<typeof postgres>) {
  // Idempotent DB-role creation. The role gets BYPASSRLS so admin queries
  // see every tenant. Tenant-facing code keeps using matgary_app (no bypass).
  // ADMIN_DB_PASSWORD is read from env so the SQL never carries a credential.
  // SEC-19: no default password in production (resolveAdminDbPassword throws).
  const adminPassword = resolveAdminDbPassword();
  // Postgres can't parametrise role names or passwords in a regular query —
  // we need to interpolate. The name is a constant and the password is
  // quote-escaped below.
  const safeName = "matgary_admin";
  const safePw = adminPassword.replace(/'/g, "''");
  await sql.unsafe(`
    DO $$ BEGIN
      CREATE ROLE ${safeName} LOGIN PASSWORD '${safePw}';
    EXCEPTION WHEN duplicate_object THEN
      ALTER ROLE ${safeName} WITH LOGIN PASSWORD '${safePw}';
    END $$;
  `);
  await sql.unsafe(`ALTER ROLE ${safeName} BYPASSRLS;`);
  // The database this migration runs against — not a hardcoded "matgary"
  // (which granted nothing on staging / test databases with another name).
  await sql.unsafe(
    `DO $$ BEGIN EXECUTE format('GRANT CONNECT ON DATABASE %I TO ${safeName}', current_database()); END $$;`,
  );
  await sql.unsafe(`GRANT USAGE ON SCHEMA public TO ${safeName};`);
  await sql.unsafe(
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${safeName};`,
  );
  await sql.unsafe(
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${safeName};`,
  );
  await sql.unsafe(
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${safeName};`,
  );
  await sql.unsafe(
    `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${safeName};`,
  );
}

/** Re-assert the least-privilege policy for the app / admin roles (SEC-19).
 *  Idempotent; also shipped as migration 0084. */
async function applyRolePrivileges(sql: ReturnType<typeof postgres>) {
  for (const stmt of ROLE_PRIVILEGE_SQL) await sql.unsafe(stmt);
}

async function seedBootstrapAdmin(sql: ReturnType<typeof postgres>) {
  // bcrypt cost 12 — matches the spec rules. Generated in-process so the
  // SQL migration file never carries a credential.
  const hash = await bcrypt.hash(BOOTSTRAP_PASSWORD, 12);
  await sql`
    INSERT INTO admins (email, password_hash, display_name, role, must_rotate)
    VALUES (${BOOTSTRAP_EMAIL}, ${hash}, 'Platform Admin', 'super_admin', true)
    ON CONFLICT (email) DO NOTHING
  `;
}

async function seedPlatformPlans(sql: ReturnType<typeof postgres>) {
  for (const p of PLAN_SEED) {
    await sql`
      INSERT INTO platform_plans (
        key, label_ar, label_en, tagline_ar, tagline_en,
        monthly_egp, purchasable, features_ar, features_en, sort_order
      ) VALUES (
        ${p.key}, ${p.label_ar}, ${p.label_en}, ${p.tagline_ar}, ${p.tagline_en},
        ${p.monthly_egp}, ${p.purchasable},
        ${sql.array(p.features_ar as unknown as string[])},
        ${sql.array(p.features_en as unknown as string[])},
        ${p.sort_order}
      )
      ON CONFLICT (key) DO NOTHING
    `;
  }
}

/**
 * L-B1 — migrations run against a LIVE database (infra/deploy.sh migrates
 * before the old app container is replaced). Drizzle applies every pending
 * migration in ONE transaction, so a batch such as 0081-0085 takes ACCESS
 * EXCLUSIVE locks on ~30 hot tables and holds them until commit. Without a
 * lock_timeout, a lock request stuck behind one long-running query makes
 * every later request on that table queue behind the migration: an outage.
 *
 * With lock_timeout the migration gives up after a few seconds instead
 * (the whole transaction rolls back — nothing is half-applied) and is
 * retried with backoff. statement_timeout bounds one statement once it has
 * its locks (0 = off). Both are env-tunable; see infra/OPERATOR-SECURITY-STEPS.md.
 */
export function migrationLockSettings(env: NodeJS.ProcessEnv = process.env) {
  const ms = (v: string | undefined, dflt: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : dflt;
  };
  return {
    lockTimeoutMs: ms(env.MIGRATION_LOCK_TIMEOUT_MS, 5_000),
    statementTimeoutMs: ms(env.MIGRATION_STATEMENT_TIMEOUT_MS, 0),
    retries: ms(env.MIGRATION_LOCK_RETRIES, 6),
    backoffMs: ms(env.MIGRATION_RETRY_BACKOFF_MS, 5_000),
  };
}

/** 55P03 lock_not_available (lock_timeout), 40P01 deadlock_detected. */
export function isRetryableLockError(err: unknown): boolean {
  const codes = [err, (err as { cause?: unknown })?.cause].map((e) => (e as { code?: string })?.code);
  return codes.includes("55P03") || codes.includes("40P01");
}

async function runMigrationsWithLockTimeout() {
  const cfg = migrationLockSettings();
  for (let attempt = 0; ; attempt++) {
    const conn = postgres(process.env.DATABASE_URL!, {
      max: 1,
      connection: {
        lock_timeout: cfg.lockTimeoutMs,
        statement_timeout: cfg.statementTimeoutMs,
        application_name: "matgary-migrate",
      },
    });
    try {
      await migrate(drizzle(conn), { migrationsFolder: "lib/db/migrations" });
      return;
    } catch (err) {
      if (!isRetryableLockError(err) || attempt >= cfg.retries) throw err;
      const wait = cfg.backoffMs * (attempt + 1);
      console.warn(
        `[migrate] could not take a lock within ${cfg.lockTimeoutMs} ms (attempt ${attempt + 1}/${cfg.retries + 1}); ` +
          `rolled back, retrying in ${wait} ms`,
      );
      await new Promise((r) => setTimeout(r, wait));
    } finally {
      await conn.end();
    }
  }
}

async function main() {
  console.log("Running migrations...");
  await runMigrationsWithLockTimeout();
  console.log("Migrations complete.");
  const sql = postgres(process.env.DATABASE_URL!, { max: 1 });

  // Idempotent post-DDL steps for the platform-admin initiative. Each is
  // safe to re-run — they no-op when the role / row already exists.
  // In production a missing / weak ADMIN_DB_PASSWORD aborts the migration
  // (resolveAdminDbPassword throws before any SQL runs) instead of being
  // logged and skipped.
  resolveAdminDbPassword();
  try {
    await ensureAdminRole(sql);
    console.log("Admin DB role matgary_admin ready.");
  } catch (err) {
    console.warn(
      "[migrate] Could not provision matgary_admin role (continuing):",
      err instanceof Error ? err.message : err,
    );
  }
  await applyRolePrivileges(sql);
  console.log("Role privileges applied (matgary_app least privilege).");
  try {
    await seedBootstrapAdmin(sql);
    console.log(`Bootstrap admin ${BOOTSTRAP_EMAIL} ensured.`);
  } catch (err) {
    console.warn(
      "[migrate] Could not seed bootstrap admin (table missing?):",
      err instanceof Error ? err.message : err,
    );
  }
  try {
    await seedPlatformPlans(sql);
    console.log("Platform plans seeded.");
  } catch (err) {
    console.warn(
      "[migrate] Could not seed platform_plans (continuing):",
      err instanceof Error ? err.message : err,
    );
  }

  await sql.end();
}

// Run only as a script (tests import the helpers above).
if (process.argv[1] && /migrate\.(ts|js|mjs|cjs)$/.test(process.argv[1])) {
  main().catch((err) => {
    console.error("Migration failed:", err);
    process.exit(1);
  });
}
