# Operator steps — DB, payments and infra security fixes (round 2)

Repo changes cannot change production configuration or credentials. These are
the steps the operator runs on the server. Nothing here prints or needs a
secret in a shell history: put values in the server's `.env` with an editor.

## 1. Deploying migrations 0081–0085 and 0088 (L-B1)

`lib/db/migrate.ts` now connects with `lock_timeout` (default 5000 ms) and
retries a lock failure with backoff (default 6 retries, 5 s × attempt). A
failed attempt rolls the WHOLE batch back — nothing is half-applied — so live
traffic never queues behind a migration for more than one timeout.

The 0081–0085 batch takes ACCESS EXCLUSIVE locks on ~30 tables in one
transaction (plus a unique-index build on `payment_attempts` and an FK
validation; both tables are small). 0088 only replaces policies, a trigger
and two functions on `tenants`, `tenant_members`, `auth_devices` (no rewrite,
no data change). Recommended:

1. Pick a quiet window (early morning Cairo time).
2. Deploy with the app drained for the migration step:

   ```sh
   STORO_MIGRATE_DRAINED=1 STORO_HOST=<vps> infra/deploy.sh
   ```

   This stops `app` and `cron` before `migrate`, then starts the new build.
   Expected downtime: the migration itself (seconds) plus container start.
3. Without draining, the default lock timeout makes the run fail fast instead
   of blocking; re-run the deploy if it reports `could not take a lock`.
   Tunables (numbers only): `MIGRATION_LOCK_TIMEOUT_MS`,
   `MIGRATION_LOCK_RETRIES`, `MIGRATION_STATEMENT_TIMEOUT_MS` (0 = off).

Verify after deploy (as the superuser, read-only):

```sql
SELECT tablename, policyname, cmd FROM pg_policies
 WHERE tablename IN ('tenants','tenant_members','auth_devices') ORDER BY 1,2;
-- expect: *_tenant_context (ALL) on all three, tenants_directory_read,
-- tenants_token_lookup, tenant_members_user_lookup, auth_devices_user_scope,
-- auth_devices_token_lookup, auth_devices_token_update.
SELECT has_column_privilege('matgary_app','tenants','suspended_at','UPDATE');   -- f
SELECT has_table_privilege('matgary_app','subscriptions','DELETE');              -- f
```

Smoke after deploy: sign in on web and mobile, refresh a mobile session,
sign out on mobile, open `/api/v1/auth/devices`, a pay link, and let one cron
tick run (`docker compose logs cron`).

## 2. App-role privileges (SEC-19 residual)

Applied automatically by 0088 and re-applied by every `migrate` run
(`lib/db/role-config.ts`): the app role can update only
`tenants(name, slug, deletion_scheduled_at)` and
`subscriptions(plan, status, current_period_start, current_period_ends_at,
cancelled_at, amount_egp, paymob_last_order_id, updated_at)`; it can no
longer delete subscriptions or change suspension / demo / trial fields;
`sale_exceptions` stays append-only even after a restore re-runs the blanket
GRANT. **After any restore**, run the `migrate` service once so these are
re-asserted.

### The admin pool in the app container (not changed — decision needed)

`ADMIN_DATABASE_URL` (BYPASSRLS) is still passed to the `app` container
(`docker-compose.prod.yml`). It cannot be removed today: the platform admin
panel (`/admin`, `/api/admin/*`), the WhatsApp webhook pipeline
(`lib/whatsapp/system-db.ts`), demo cloning and billing reminders run in the
same Next.js process and use it. The `cron` container already holds no DB
credentials. Splitting needs an architecture change:

- run a second service from the same image (`admin`) that alone receives
  `ADMIN_DATABASE_URL`, route `/admin` and `/api/admin/*` to it in nginx
  (and refuse those paths on the tenant app);
- move the webhook ingest + demo clone + reminders to SECURITY DEFINER
  functions or to that service.

Owner decision: schedule the split, or accept the residual.

## 3. Backups (L-B4)

`infra/backup.sh` now fails loudly (non-zero exit, no file kept) when
`pg_dump`, `gzip` or `age` fails mid-stream, when the gzip stream is
truncated, or when pg_dump's end-of-dump marker is missing.

Encryption is still opt-in because it needs an external key:

1. On a machine that is NOT the server: `age-keygen -o storo-backup.key`
   (keep it offline / in the password manager; it is the only way to restore).
2. Put the public key (`age1…`) in the server `.env` as
   `BACKUP_AGE_RECIPIENT=age1…` and set `BACKUP_REQUIRE_ENCRYPTION=1`.
3. `docker compose -f docker-compose.prod.yml up -d backup`, then run one
   backup by hand and check the file ends in `.sql.gz.age`.
4. Restore drill: copy one dump to the offline machine,
   `BACKUP_AGE_IDENTITY=storo-backup.key infra/restore.sh <file>` against a
   scratch database.
5. Optional: `BACKUP_AGE_VERIFY_IDENTITY=<path>` makes every backup do a full
   decrypt test — only if a (separate, restricted) key can live on the host.

## 4. Payments (M-5, L-B2)

No configuration change. If production ever had an EasyKash payment marked
"already settled" without activation, find it (superuser):

```sql
SELECT tenant_id, paymob_order_id, status, attempted_at
  FROM payment_attempts
 WHERE provider = 'easykash' AND status = 'pending'
   AND attempted_at > now() - interval '60 days';
SELECT count(*) FROM payment_attempts WHERE paymob_transaction_id = 'easykash:';
```

A pending attempt whose payment EasyKash shows as PAID can now be settled by
the owner opening the "back from payment" page again (the confirm route
re-queries EasyKash). Logs now carry `payments.settle.txn_id_conflict` at
error level when a provider transaction id collides — alert on it.

## 5. Mobile release guard (L-D4)

A local release test against a dev server now needs BOTH
`STORO_ALLOW_DEV_ENV_IN_RELEASE=1` and `STORO_UPDATE_CHANNEL=local` (or
`development`), and can only waive the https API-URL check: dev credentials
(`EXPO_PUBLIC_DEV_*`) are refused in every release bundle.

## 6. Secret scanning (L-D2)

The fallback scanner's placeholder list is now exact. Still open (not
verifiable here without the gitleaks binary): `.gitleaks.toml` allowlists
test paths for ALL rules. With gitleaks ≥ 8.25 move those paths into an
`[[allowlists]]` block with `targetRules = ["generic-api-key", "jwt"]`, test
it in CI, then bump the pinned image in `.github/workflows/secret-scan.yml`.
The pre-commit hook stays opt-in: `npm run secrets:hooks` once per clone.
