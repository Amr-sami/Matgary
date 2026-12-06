# Storo Security Closure Report

- **Product:** Storo, an Arabic-first, Egypt-first multi-tenant retail POS SaaS (web, mobile, API).
- **Code:** branch `security/remediation` @ `f94c8fc` (worktree `.worktrees/security`), base `f1215ec`.
- **Date:** 2026-12-07.
- **Sources:**
  - the original audit (`audit/REPORT.md`, SEC-01 to SEC-28 plus informational items);
  - round-1 engineer notes (auth, db, pos, fin, int, offline, deps);
  - the validation inventory and the server/web/mobile validation notes;
  - the independent second review and the round-2 notes (fix-auth, fix-pos, fix-db);
  - the runtime PoC rerun, the baseline, and the operator runbook `infra/OPERATOR-SECURITY-STEPS.md`.
- **Spot checks against the code:** the merge list, migrations 0079–0088 and the journal, the offline reload-loop fix (`e3971db`), and every regression test file cited below (all present).

No secrets, tokens or passwords appear in this report.

**Honesty note on test runs.** Earlier test and build runs in this cycle accidentally used the pre-upgrade install (`next` 16.2.3), because the worktree's `node_modules` had not been reinstalled after the dependency merge. This was found in the PoC rerun as NEW-2. Every number in section D comes from the real install after `npm ci`:

- `next` 16.5.0;
- `xlsx` 0.20.3 from cdn.sheetjs.com, pinned by sha512;
- `nodemailer` 10.6.4;
- `zod` 4.6.7.

---

## A. Remediation summary

**Status keys**

- **Fixed:** closed in code, with tests.
- **Fixed-partial:** closed in code, but a documented residual remains.
- **Accepted:** the residual is accepted, with a stated justification.
- **Ext. blocked:** needs an action outside the repo.
- **Owner decision:** the remaining part is a product rule the owner has to set.

Paths are relative to `apps/web` unless they say otherwise. Test files live under `apps/web/tests/`.

### A.1 Audit findings SEC-01 to SEC-28

| ID | Original severity | Final status | Main files | Fix | Regression tests | Evidence | Remaining limitation |
|---|---|---|---|---|---|---|---|
| SEC-01 WhatsApp quarantine cross-tenant read | High | Fixed | `lib/whatsapp/{system-db,webhook-events,webhook-processor,jobs}.ts`, `app/api/whatsapp/webhook/events/**`, new `app/api/admin/whatsapp/quarantine/**`, migration 0081 | The tenant API refuses `scope=quarantine` with 403. Replay is tenant-bound and returns one uniform 404 for any id that is not the caller's. Quarantine moved to platform admin (`it.read`/`it.manage`, audited). FORCE RLS on `wa_webhook_events`. FK changed to ON DELETE CASCADE. A sibling bug was fixed on the way: inbound events were always quarantined. | `security/wa-webhook-quarantine.test.ts` (10) | PoC: B owner gets 403, foreign replay gets 404, the app role cannot insert a NULL-tenant row | Live Meta delivery not tested (external). Rows orphaned before 0081 are kept, admin-only. |
| SEC-02 Suspension ignored by existing sessions | High | Fixed | `lib/api/auth-helpers.ts`, `lib/auth.ts`, `lib/admin/tenant-actions.ts`, `lib/page-session.ts`, `middleware.ts` | The Node jwt callback re-derives every claim from the database. `requireTenant` applies the suspension, must-change-password and subscription checks for both cookie and bearer sessions. Suspension busts the cache for every member. | `unit/session-revocation-existing.test.ts` | PoC: cookie and bearer reads and writes get 403 TENANT_SUSPENDED immediately | `/sales` still serves its client shell (all its data APIs are refused). An ops CLI running with a different `NODE_ENV` sees a 60 s cache window. |
| SEC-03 Green API SSRF with reflection | High | Fixed | `lib/whatsapp/green-api-url.ts`, `lib/whatsapp/green-api.ts`, `lib/net/ip-policy.ts`, send / send-pdf / settings routes, `lib/cron/auth.ts` | Strict https host allow-list, checked on write and before every send. A connect-time DNS check pins a public IP (defeats DNS rebinding). Redirects are not followed; 15 s timeout; 64 KB cap; upstream bodies are never reflected. The cron secret is checked before the rate limit. Sibling fixed: the Maps short-link resolver. | `unit/green-api-ssrf.test.ts` (92), `unit/cron-guard-order.test.ts`, `unit/maps-resolve-ssrf.test.ts` | PoC: 11 bad URLs get 400; a legacy internal row gets 502 with 0 canary hits; 12 bad cron secrets get 401, never 429 | A new Green API host shape would need adding to the allow-list. No total deadline (idle timeout only). |
| SEC-04 Committed Green API credential | High | Fixed in repo / **Ext. blocked** | Script deleted; `.gitleaks.toml`, `.github/workflows/secret-scan.yml`, `scripts/secret-scan.mjs`, optional pre-commit hook | Credential file removed. Secret scanning added to CI, with a fallback scanner. Scanner gaps were closed in round 2. | `unit/secret-scan-fixtures.test.ts`, `infra/secret-scan.test.ts` | Tree scan: 0 findings | **The token has NOT been rotated.** Rotation is external, and the owner has deferred Green API work. The token stays in git history. |
| SEC-05 Vulnerable dependencies | High | Fixed-partial | `package.json`, `package-lock.json`, `lib/ai/import/parse.ts`, `lib/mailer.ts` | Upgrades: next 16.5.0, SheetJS 0.20.3 (CDN, sha512-pinned), nodemailer 10.6.4, zod 4.6.7, sharp 0.35.6, Sentry 10.78, vitest 4. The parser is hardened (magic bytes, zip-bomb budget, prototype-key refusal, row/column limits). | `unit/ai-import-parse-hardening.test.ts` (26); full suite | npm audit: 0 critical, 3 high, 13 moderate. Middleware smoke test 23/23. `next build` OK on 16.5.0. | 3 high (mobile expo-router) need Expo SDK 58 (owner decision). Build-only moderates remain. next-auth is still the latest 5.0.0 beta. `npm ci` needs egress to cdn.sheetjs.com (confirmed reachable from production). |
| SEC-06 Cashier price, backdate, oversell | High | Fixed (cap: Owner decision) | `lib/sales/exceptions.ts`, `lib/repo/operations.ts`, cart / sales / sale-edit routes, `components/sales/SaleForm.tsx`, migrations 0085 and 0087 | New permissions `override_price`, `backdate_sales` (72 h window; future dates beyond 15 min refused for everyone) and `oversell`. Every exception is written in the same transaction to the append-only `sale_exceptions` table. Round 2 also audits staff discounts (M-1) and list-price changes around a sale (M-2), with an owner view on /activity. | `unit/sale-exceptions-repo.test.ts` (73+), `unit/sec-second-review-pos.test.ts` | PoC: 403 PRICE_OVERRIDE / BACKDATE / OVERSELL; stock unchanged | Discounts are audited but not capped. The maximum discount, the 72 h window and the 2 h price-change window are owner decisions. |
| SEC-07 Offline outbox mis-attribution and loss | High | Fixed | `lib/offline/{outbox-core,outbox,db,recordCartSale}.ts`, `components/offline/OfflineIndicator.tsx`, `components/layout/AppShell.tsx`, cart route (L-D1) | Each row is bound to tenant, user and actor; a drain sends only the signed-in identity's rows. 401/403/429/5xx stay pending. Leases, a cross-tab lock and legacy-row quarantine added. The queue UI is now rendered. The server refuses a mismatched `X-Outbox-User` (401). | `unit/offline-outbox-core.test.ts` (46), `unit/outbox-user-binding.test.ts` | Real-browser PoC: user A's queued sale is untouched under user B and syncs under A | Unsent rows keep customer PII in IndexedDB until synced or discarded (Accepted: by design). |
| SEC-08 Profit reports open to all members | Medium | Fixed | `app/api/reports/{monthly,weekly}/route.ts`, `lib/finance/visibility.ts` | Requires `view_insights`; profit and COGS are nulled without `view_profit`. | `repo/sec-money-visibility-routes.test.ts` | PoC: cashier 403; supervisor gets null profit | None |
| SEC-09 Cost visible to every role | Medium | Fixed (L-C4: Owner decision) | Products / sales / history / activity / count report / PO / CSV routes; web and mobile inventory UI; `lib/ai/tools/_visibility.ts` | Cost fields need `view_cost`, which only the owner has by default. Stripped server-side. Cost writes without `view_cost` are dropped or refused. CSV import no longer wipes cost (L-C5). | `repo/sec-money-visibility-routes.test.ts`, `unit/money-visibility.test.ts` | PoC: only the owner gets `costPrice` / `costPriceAtSale`; granting `view_cost` takes effect on the next request | Unit cost can be derived from narrow COGS windows by `view_profit` holders (L-C4, owner decision). PO cost stays visible to `manage_purchases` holders by design. |
| SEC-10 `view_profit` bypass | Medium | Fixed | insights overview/deep, financials overview/pnl/trends/profitability routes | Central redaction everywhere; COGS nulled together with profit; sorting by a redacted figure falls back to revenue. | `repo/sec-money-visibility-routes.test.ts` | PoC: supervisor gets null profit | None |
| SEC-11 `manage_team` escalation | Medium | Fixed | `lib/repo/team.ts`, team routes, compensation route, `lib/ai/tools/payroll-v1.ts` | Only the owner changes permissions or resets passwords. No one grants more than they hold. Compensation needs `manage_payroll`. No self-compensation through REST or AI (L-A1). | `unit/team-authz.test.ts`, `repo/ai-payroll-writes.test.ts` | PoC: self-escalation 403; password reset 403 OWNER_ONLY | Self-adjustments (bonus/deduction) remain allowed (owner decision). The UI still shows permission toggles to non-owners (the server refuses them). |
| SEC-12 Return restocks the wrong product | Medium | Fixed | `lib/repo/operations.ts` (`recordReturnTx`), returns routes | The product is taken from the locked sale line; a mismatch gets 400. | `unit/sale-exceptions-repo.test.ts` | PoC: 400 RETURN_PRODUCT_MISMATCH | None (L-C6 stock after void/edit fixed in round 2) |
| SEC-13 Any member renames the store | Medium | Fixed | `lib/onboarding/complete.ts`, v1 route, server action | Owner-only (from the membership row), one-shot conditional update, refused during impersonation. | `unit/team-authz.test.ts` | PoC: cashier 403; replay 409 | Stale comment only |
| SEC-14 Changes do not revoke sessions | Medium | Fixed | `lib/session-revocation.ts`, team / password-reset / account-security / tenant-actions | One revocation path (token-version bump, device tombstone, cache bust, Redis marker) on every credential, permission and membership change. Round 2 closed the cache-refill race and the `resetOwnerPassword` read-then-set race (L-A5). | `unit/session-revocation-existing.test.ts`, `unit/user-context-refill-race.test.ts`, `unit/admin-reset-owner-password.test.ts` | PoC: every case gets 401 on bearer and cookie | Web cookies do not consult the Redis marker (window is about 0 s after the race fix). |
| SEC-15 Login/2FA rate-limit race | Medium | Fixed | `lib/ratelimit.ts`, `lib/auth-throttle.ts`, `lib/auth.ts`, native login | Atomic reserve-before-bcrypt (Lua); per-user TOTP limit; atomic challenge consume; TOTP replay blocked (L-A2). | `unit/auth-throttle-burst.test.ts`, `unit/totp-replay.test.ts` | PoC: 30 parallel attempts give 5 × 401 + 25 × 429 | Distributed lockout of one account is possible (deliberate trade-off) |
| SEC-16 Paymob trusts unsigned fields | Medium | Fixed / live callbacks Ext. blocked | `lib/repo/subscriptions.ts`, `lib/payments/{paymob,easykash,easykash-settle}.ts`, webhook route, migration 0083 | Settlement is bound to our own attempt row (plan, amount, currency). Constant-time HMAC. Refund, void and pending callbacks are ignored. Round 2: EasyKash blank-reference fix (M-5); amount checked against the attempt, not today's price (L-B2). | `security/payment-settlement.test.ts` | Unsigned Paymob / EasyKash callbacks get 401 | Provider keys are empty (payment work skipped); live callbacks not tested. |
| SEC-17 Subscription double credit | Medium | Fixed | migration 0083, `lib/repo/subscriptions.ts` | Partial UNIQUE index (duplicates moved aside, nothing deleted), row locks, conditional status flip. A 23505 counts as a duplicate only for the named constraint. | `security/payment-settlement.test.ts` (10 concurrent settlements give 1 credit) | Code and tests | No subscription row means nothing to lock (Info) |
| SEC-18 Tenant tables without RLS | Medium | Fixed | migrations 0081, 0082, 0088; `lib/db/index.ts` (scopes) | ENABLE + FORCE RLS on every `tenant_id` table, all with the NULLIF guard. 0088 removed the open "no tenant set" branch on `tenants`, `tenant_members` and `auth_devices`; pre-tenant lookups now go through named scopes (user, token, directory, SECURITY DEFINER checks). | `security/rls-coverage.test.ts`, `security/pre-tenant-scopes.test.ts` | PoC (before 0088) showed the residual; 0088 tests show nothing is listed without a context | Any new pre-tenant query must use a named scope. |
| SEC-19 DB privileges too broad | Medium | Fixed-partial (Owner decision) | `lib/db/{index,migrate,role-config}.ts`, migrations 0084 and 0088, `docker-compose.prod.yml`, `app/readyz` | No superuser fallback. `/readyz` fails on a superuser or BYPASSRLS role. Migrate requires a strong admin DB password. Admin tables revoked from the app role. Column-level UPDATE on `tenants` / `subscriptions`. Privileges re-asserted on every migrate. | `security/db-roles.test.ts` | Production preflight: the app connects as `matgary_app`; `ADMIN_DB_PASSWORD` is set | The app container still holds the BYPASSRLS `ADMIN_DATABASE_URL`; splitting the admin service is an owner decision. |
| SEC-20 AI read gates and import binding | Medium | Fixed | `lib/ai/tools/{sales,payroll,reasoning,import,_visibility}.ts`, `lib/ai/import/{binding,execute,session}.ts` | Every read tool has a permission gate. Central cost/profit redaction. `get_shop_pulse` no longer puts cost in its text (M-3). Import bound to a hash of the previewed rows, with an atomic claim and a row lock (L-C1). The F5 staged-write pipeline is unchanged. | `repo/sec-ai-visibility-import.test.ts`, `unit/sec-second-review-pos.test.ts` | PoC: stale token gets "changed after preview", replay gets 409 | After editing a row the UI does not re-preview automatically; the user asks again. |
| SEC-21 Impersonation and 2FA re-enrolment | Medium | Fixed | `lib/repo/account-security.ts`, `lib/auth.ts`, `auth-helpers.ts` | Enrolment needs the current password and cannot overwrite an existing factor. Impersonation is read-only and its exit and expiry are enforced server-side. | `unit/account-security-hardening.test.ts`, `unit/session-revocation-existing.test.ts` | PoC: writes get 403 IMPERSONATION_READ_ONLY; after exit 401 | No write-mode impersonation is offered. |
| SEC-22 Platform admin login hardening | Medium | Fixed (operator steps) | `app/api/admin/auth/**`, `lib/admin/{session,mfa,mfa-enrollment-codes,rate-limit}.ts`, migrations 0080 and 0086, `scripts/admin-mfa-enrollment-code.ts` | Admin TOTP with an MFA wall; per-account and per-IP limits that fail closed; hashed session tokens. First enrolment now needs a one-time code issued out of band (M-7). | `unit/admin-mfa-enrollment-code.test.ts`, `unit/account-security-hardening.test.ts`, `unit/admin-must-rotate.test.ts` | Code and tests (no runtime PoC: no admin TOTP in the PoC DB) | Admins must be enrolled through the CLI bootstrap after deploy. Alerting on enrolment events is not wired. |
| SEC-23 Rate limit fails open on Redis error | Low | Fixed | `lib/ratelimit.ts` | `failClosed` on every auth limiter. | `unit/auth-throttle-burst.test.ts` | Tests | Non-auth limiters stay fail-open (by design) |
| SEC-24 Raw DB error text in 500s | Low | Fixed | `lib/api/safe-error.ts` and the routes listed in notes-int | Generic `{error:"INTERNAL", requestId}`; the redacted cause goes to logs. Malformed ids now get 400 (NEW-5). | `unit/safe-error.test.ts`, `unit/malformed-id-400.test.ts` | Tests | Meta / PDF error text can appear in `failureReason` (Info) |
| SEC-25 Loyalty redemption race | Low | Fixed | `lib/repo/loyalty.ts` | Upsert then `FOR UPDATE`; a short balance gets 409. AI rollback of a customer is now atomic (L-C3). | `unit/sale-exceptions-repo.test.ts` (8 concurrent redemptions give 3), `unit/ai-rollback-customer-atomic.test.ts` | Tests fail on the old code and pass on the new | Points are not reversed on return or void (pre-existing, Info) |
| SEC-26 Shared-device leftovers | Low | Fixed | `lib/offline/device-session.ts`, `components/offline/AccountGuard.tsx`, every sign-out path, `lib/ai-chat/state.ts` | Account data cleared on every sign-out and account switch; AI chat stored per user. | `unit/sw-cache-rules.test.ts`, `unit/ai-chat-state.test.ts` | Browser: caches and snapshot cleared at sign-out | Without a sign-out, the last account's catalogue stays viewable offline until someone else signs in (by design). |
| SEC-27 CSP report-only, CF header, admin bypass header | Low | Fixed in repo / nginx Ext. blocked | `lib/csp.ts`, `middleware.ts`, `lib/request-ip.ts`, `lib/admin/middleware.ts`, `infra/nginx/storo.conf` | CSP enforced with a nonce and `strict-dynamic` (a nonce bug was fixed). `x-admin-bypass` removed. The CF IP is trusted only when nginx marks a Cloudflare peer. | `unit/csp.test.ts`, `unit/request-ip.test.ts`, `unit/admin-gate-bypass.test.ts` | 20 pages with enforced CSP and 0 violations; admin bypass gets 404 | `style-src 'unsafe-inline'` remains. Production nginx, `cloudflare-geo.conf` and the Cloudflare settings are operator steps. |
| SEC-28 Small authorization gaps | Low | Fixed | `lib/repo/tenant-refs.ts`, product-image route, `lib/csv-cell.ts`, push-token route plus migrations 0079 and 0086, demo exit, customers / billing / AI metrics routes | Foreign-id checks; images need a session and the tenant's own path; CSV formula escaping; push token bound to the install; demo exit is a same-origin POST; brand category ownership (L-C2); AI receipt settings need `manage_whatsapp` (L-C7). | `repo/foreign-refs.test.ts`, `unit/sec28-authz-gaps.test.ts`, `unit/push-token-binding.test.ts` | PoC: anonymous image 401, foreign 404; demo exit GET 405 | A removed member's task-assignee name shows empty. Supplier PATCH on a foreign id answers 200 no-op (cosmetic). |

### A.2 Informational items from the audit

| Item | Status | Fix / test | Remaining |
|---|---|---|---|
| `financial_categories` NULL-tenant WITH CHECK | Fixed | 0082 split read/write policies; `security/rls-coverage.test.ts` | — |
| Policies without the empty-setting guard | Fixed | 8 policies recreated with NULLIF (0082) | — |
| Logger redaction | Fixed | `lib/logger.ts` scrubs keys and string values (phones, e-mails, tokens, SQL params); `unit/logger-redaction.test.ts` | Debug logs in `/api/ai/confirm` do not go through the logger |
| AI metrics cross-tenant | Fixed | Tenant route retired (404); moved to admin `it.read` | — |
| Backups unencrypted | Fixed-partial | `infra/backup.sh`: umask 077, optional `age`, pipefail and integrity checks; `infra/backup-script.test.ts` | Encryption is opt-in until the operator provides a key (G) |
| TOTP secrets in plaintext | Fixed | AES-GCM sealing plus a backfill CLI (`scripts/seal-totp-secrets.ts`); `unit/totp-seal-backfill.test.ts` | The CLI must be run once in production |
| `eas update` with dev env | Fixed | `apps/mobile/release-env-guard.cjs`, with the escape hatch tightened (L-D4); `release-env-guard.test.ts` | Dev values must move to `.env.development.local` |
| Service worker never registered / shared HTML cache | Fixed | AppShell registers it; per-account page cache labelled by the rendering response (L-D3); offline reload loop fixed (`e3971db`, `history.replaceState`); `unit/sw-cache-rules.test.ts`, `unit/sales-offline-no-reload-loop.test.ts` | Offline reload works only after `/sales` has been opened online once |

### A.3 Second-review Medium findings (M-1 to M-7)

| ID | Status | Fix | Tests | Remaining |
|---|---|---|---|---|
| M-1 Discounts under-ring with no audit row | Fixed (audit) / Owner decision (cap) | `sale_exceptions` kind `discount` on cart, legacy sale, sale edit and replay, with a percentage column; owner view via `GET /api/sales/exceptions` and the /activity panel | `unit/sec-second-review-pos.test.ts`, `unit/sale-exceptions-repo.test.ts` | No cap (a 100 % discount is still possible, now recorded) |
| M-2 List-price edit around a sale | Fixed (audit) / Owner decision | Append-only `product_price_changes` on every price path; `price_change_near_sale` exception (2 h before the sale / 72 h restore) | `unit/sec-second-review-pos.test.ts` | Not correlated when a different user rings the sale; whether the supervisor keeps `manage_inventory` is an owner decision |
| M-3 `get_shop_pulse` cost leak | Fixed | No inventory value or tied-up value without `view_cost`; customer and supplier signals gated | `unit/sec-second-review-pos.test.ts` | Count of zero-cost products is still shown (same as an existing tool) |
| M-4 Offline replays refused permanently | Fixed / Owner decision | Mobile shows "held for review" with the code (row kept, retry reuses the same idempotency key); server logs `sale.replay_held` for the owner | `apps/mobile/src/offline/__tests__/classify.test.ts` | Signed catalogue snapshot vs owner-review booking is an owner decision; a retry by the owner books under the owner |
| M-5 EasyKash false "duplicate" | Fixed | Blank provider refs treated as absent; fallback id; constraint-checked 23505 | `security/payment-settlement.test.ts` | Inquiry response format unconfirmed (provider not live) |
| M-6 Demo template password committed | Fixed in code / Ext. (rotate) | Template owner cannot sign in (web and native); seed uses a random password and rotates on re-run, and refuses a fixed value in production. Merge interaction fixed in `d229013` (the guard now reads through the 0088 scope) | `unit/demo-template-login.test.ts` (4/4) | The old value is in git history: re-run the seed in production |
| M-7 Admin MFA trust-on-first-use | Fixed | One-time enrolment code (super-admin or CLI), single use, hashed, audited | `unit/admin-mfa-enrollment-code.test.ts` | Bootstrap CLI and enrolment of every admin (G) |

### A.4 Second-review Low findings (15)

| ID | Status | Fix (test) |
|---|---|---|
| L-A1 AI self-compensation | Fixed | Refused at preview and at execute, from the live role (`repo/ai-payroll-writes.test.ts`) |
| L-A2 TOTP replay | Fixed | Last-accepted step stored per principal (Lua CAS) (`unit/totp-replay.test.ts`) |
| L-A3 Push token binding | Fixed | Cross-user takeover only from the same server-derived install, and only after the previous holder has left (`unit/push-token-binding.test.ts`) |
| L-A4 SSE outlives revocation | Fixed | Heartbeat re-check, at most 25 s (`unit/notification-stream-liveness.test.ts`) |
| L-A5 resetOwnerPassword race | Fixed | Atomic increment (`unit/admin-reset-owner-password.test.ts`) |
| L-B1 Migration locking | Fixed (operator step) | `lock_timeout` plus retry; `STORO_MIGRATE_DRAINED=1` (`unit/migrate-lock-timeout.test.ts`) |
| L-B2 EasyKash compares to today's plan price | Fixed | Compared with the attempt amount (`security/payment-settlement.test.ts`) |
| L-B3 Open pre-tenant RLS branch | Fixed | Migration 0088 named scopes (`security/pre-tenant-scopes.test.ts`) |
| L-B4 Backup truncation | Fixed (encryption opt-in) | pipefail, gzip and end-of-dump checks (`infra/backup-script.test.ts`) |
| L-C1 Import replaceRows race | Fixed | Row lock plus closed-status refusal (`unit/sec-second-review-pos.test.ts`) |
| L-C2 Brand categoryId ownership | Fixed | `ownsCategory` (same file) |
| L-C3 AI rollback deletes a funded wallet | Fixed | Single conditional DELETE (`unit/ai-rollback-customer-atomic.test.ts`) |
| L-C4 Unit cost derivable from COGS | **Owner decision** | Not changed: needs a definition of what `view_profit` covers |
| L-C5 CSV import wipes cost | Fixed | Cost ignored without `view_cost`; an empty cell never wipes it |
| L-C6 Stock after a return, then edit or void | Fixed | Restock `sold − returned`; an edit below the returned quantity is refused |
| L-C7 AI receipt settings permission | Fixed | `manage_whatsapp` |
| L-D1 `X-Outbox-User` not checked | Fixed | 401 OUTBOX_USER_MISMATCH (`unit/outbox-user-binding.test.ts`) |
| L-D2 Secret-scanner gaps | Fixed-partial | Exact placeholders; seeds fully scanned. The gitleaks test-path allowlist needs gitleaks ≥ 8.25 (G) |
| L-D3 SW labels from a separate lookup | Fixed | `X-Storo-Account` header on the rendered page (`unit/sw-cache-rules.test.ts`) |
| L-D4 Mobile guard escape hatch | Fixed | Fails closed (`release-env-guard.test.ts`) |

The review counted 15 Lows; the table lists the 20 L-* IDs it named, grouped as A1–A5, B1–B4, C1–C7 and D1–D4.

Selected second-review Info items closed:

- the context-cache refill race;
- TOTP backfill;
- `sale_exceptions` privileges re-asserted in `role-config`;
- logger string redaction;
- test Redis clean-up scoped to its own keys (also PoC NEW-3).

Open Info items (accepted):

- `style-src 'unsafe-inline'`;
- Green API total deadline;
- lockfile entries without integrity hashes;
- `TOTP_REQUIRED` vs `INVALID_CREDENTIALS` on admin login (kept for the two-step form; owner decision);
- `/api/account/delete` without re-authentication (30-day grace period).

---

## B. Validation coverage

**Scope.** Every row of `validation-inventory.md` §1–§13 belonging to each area was covered:

- Web: about 250 inputs in 90 files.
- Mobile: about 178 fields in 58 files.
- Server: 273 handlers.

The inventory sections are:

1. products, categories, brands
2. inventory counts
3. POS cart and sale edit
4. returns
5. customers, settlement, credit
6. suppliers and POs
7. expenses and money movements
8. collections
9. team, payroll, attendance, leave, tasks
10. settings and loyalty
11. auth, 2FA, OTP
12. reports and filters
13. admin

| Layer | Delivered | Tests |
|---|---|---|
| Shared parser | `packages/domain/src/validation/number-input.ts`: Arabic-Indic and Persian digits, `٫`/`٬`, one comma rule, never coerces junk to 0, never rounds or truncates, storage ceilings | domain 187/187 |
| Server contract | `lib/validation/schemas.ts` (`zMoney`/`zInt`/`zPercent`/`zDecimal`/`zText`/`zDateOnly`). `lib/api/validation.ts` returns 400 `VALIDATION_ERROR` with a localised `message` and `fields[]`. 93 route files moved off raw zod text. TOTP/OTP digit folding. CSV and AI import cells use the parser. | `tests/validation/routes-catalog-sales.test.ts`, `routes-finance-team.test.ts`, `auth-team-admin-import.test.ts` (48) |
| Web UI | `NumberInput` (text input with `inputMode`, LTR, inline errors); no `type="number"` on money or quantity fields; server `fields[]` mapped onto the form; `maxLength` equal to the server limit; local "today"; submit lock against double submit | `unit/forms-helpers.test.ts` plus `val-web-{inventory,pos,finance,team,settings-auth}.test.ts` (165) |
| Mobile | `number-field.ts`, `Field` error prop, `field-rules.ts` checked against server limits, single-flight submits, OTP folding, api-client `ApiError.fields`; test runner moved to tsx | `number-field`, `text-rules`, `validation-errors`, `single-flight` and `field-rules-*` tests |

**Decisions applied** (coordinator defaults from `VALIDATION-BRIEF.md`):

1. People-typed numbers always go through the shared parser, and digits are stored as Latin.
2. Money: at most 2 decimals, rejected rather than rounded; at or above 0 unless the field is signed; maximum is the existing business cap, otherwise the storage maximum.
3. Quantities, thresholds, points and days are integers.
4. Percentages are 0–100; a percentage discount above 100 is now rejected.
5. The server keeps its business minimums. Clients may be stricter than the server; clients looser than the server adopted the server's rule.
6. Financial math is unchanged.
7. Invalid customer phones on a sale are still dropped server-side; clients now show an inline error first.
8. One comma rule everywhere.
9. "Today" means the device's local day; the wire format is unchanged.
10. The 21 undefined business rules stay undefined (listed below).

**The 21 undefined business rules.** These are owner decisions. Current behaviour is recorded; nothing was invented.

| # | Rule | Current behaviour |
|---|---|---|
| 1 | Minimum selling price (0 allowed?) | Server allows 0; add-product clients require at least 1 |
| 2 | Opening stock of 0 | Server and mobile allow 0; web requires at least 1 |
| 3 | Low-stock threshold minimum | Server 0, web 1 |
| 4 | Maximum money per field | Storage ceiling only, plus existing caps (collections, cart 10M) |
| 5 | More than 2 decimals; % discount rounding | More than 2 dp now rejected; % discount amount rounding unchanged |
| 6 | 0 EGP expense / movement | Server accepts; mobile and legacy web require more than 0 |
| 7 | Decimal separator convention | Shared parser rule applied everywhere |
| 8 | Decimal quantities / units of measure | Integer only (not modelled) |
| 9 | Stock adjust below 0; maximum delta | Server allows below 0; delta bounded to int4; clients block below 0 |
| 10 | Payroll adjustment sign | Sign follows kind (bonus > 0, deduction < 0) |
| 11 | PO payment overpay | Client-only (inline error) |
| 12 | Price-override tolerance / backdate window | 72 h window and exact list price, as implemented for SEC-06 |
| 13 | Phone policy per entity | Customer phone dropped / staff phone nulled server-side; clients error inline |
| 14 | Supplier phone mobile-only vs landline | Free text |
| 15 | SKU/barcode uniqueness, charset, length | Unchanged |
| 16 | Disagreeing text limits | Server limits kept; looser clients adopted them |
| 17 | Admin password minimum | Effective 12 characters (shape check) |
| 18 | Date-only timezone semantics | Unchanged |
| 19 | Standard monthly hours: integer or decimal | Decimal at most 9999.99 accepted |
| 20 | IT renewal cost: text or money | Free text |
| 21 | Reject % discount above 100 | Now rejected (decision 4); owner to confirm |

**Needs physical-device checks:** Arabic keypads, the minus key on signed fields, OTP autofill, and RTL inline errors with VoiceOver/TalkBack (G).

---

## C. Security retest results

PoC rerun (`poc-rerun.md`):

- **Code under test:** `9209c83`, the merged tree before round 2.
- **Environment:** production build, isolated DB `matgary_test_sec`, synthetic tenants, enforced CSP.
- **Final-build rerun on `d229013` with the real install (Next.js 16.5.0 banner, migrations through 0088): done** — every finding with a runtime PoC is FIXED, no regressions. Changes vs the table below: SEC-05 FIXED (running server next 16.5.0, xlsx 0.20.3, nodemailer 10.6.4); SEC-18 FIXED (no tenant set → tenants / tenant_members / auth_devices return 0 rows, UPDATE/DELETE affect 0 rows, cross-tenant insert refused by RLS); demo template owner sign-in refused (M-6); offline `/sales` 0 navigations in 10 s (was 111); SEC-07 also verified against the server-side `OUTBOX_USER_MISMATCH`. The last two malformed-id 500s it found (`/api/suppliers/[id]`, `/api/team/[userId]/*`) were fixed in `f94c8fc` (now 404, `unit/id-param.test.ts`).
- The table below is the first (`9209c83`) rerun, kept for the original-vs-now comparison.

| ID | Original | Now | Verdict |
|---|---|---|---|
| SEC-01 | B owner read a NULL-tenant event (`count:1`, text) | 403 on quarantine scope; foreign replay 404; app role cannot insert a NULL row | Fixed |
| SEC-02 | Suspended cookie: read 200, write 201 | Cookie and bearer reads and writes 403 TENANT_SUSPENDED; dashboard goes to /service-paused | Fixed |
| SEC-03 | Internal body reflected; canary hit | 11 URLs get 400; legacy row gets 502, no reflection, 0 canary hits; cron bad secret 401, never 429 | Fixed |
| SEC-04 | File in tree | Not in tree | Fixed in repo; **rotation not done (external)** |
| SEC-05 | next 16.2.3 | The PoC artifact still had 16.2.3 (NEW-2). Since then `npm ci` installed 16.5.0, `next build` succeeds and the suite passes on it | **Fixed** (final-build rerun: server reports 16.5.0) |
| SEC-06 | 0.01 price / 2024 backdate / oversell: all 201 | 403 ×3; stock unchanged | Fixed |
| SEC-07 | Code-only | Browser: A's row untouched under B, synced under A | Fixed |
| SEC-08 / 09 / 10 | Profit and cost to all roles | Cashier 403; profit null; cost owner-only; a `view_cost` grant works | Fixed |
| SEC-11 / 12 / 13 / 14 / 15 | 200 / 201 / 200 / no revocation / 30 evaluated | 403 / 400 / 403 + 409 / 401 / 5 evaluated + 25 × 429 | Fixed |
| SEC-16 | Code-only | Unsigned callbacks 401 | Not reproducible live (keys empty) |
| SEC-18 | 15 tables without RLS | 0 tables without RLS. The no-tenant branch was still open at `9209c83` | Partial then; **Fixed by 0088** (final-build rerun: 0 rows / 0 writes without a tenant) |
| SEC-19 | App role writes admin tables | Admin INSERT denied; `/readyz` 200 | Fixed in repo; production role confirmed by preflight |
| SEC-20 | Import token reusable; reads ungated | Stale token refused; replay 409; reads FORBIDDEN | Fixed |
| SEC-21 | Full owner powers while impersonating | Writes 403; 401 after exit | Fixed |
| SEC-27 | CSP report-only; bypass header worked | Enforced CSP, nonce on 28/28 scripts; admin bypass gets 404 | Fixed in repo; nginx not verified |
| SEC-28 | Code-only | Image 401/404; demo exit GET 405; cross-site POST 403 | Fixed |
| Cross-tenant sweep | No leak | No leak, no regression | OK |

Not rerun at runtime (covered by code and tests): SEC-17, 22, 23, 24, 25.

**Service worker and offline (real Chrome):**

- Registration and the per-account page cache work; nothing under `/api` is cached.
- Sign-out deletes the page caches and the snapshot.
- Another tenant's user never receives the first user's page.
- Problems found in the rerun and what happened to them:

| Problem | Severity | Status |
|---|---|---|
| NEW-1 offline `/sales` reload loop | Medium | Fixed: shallow URL sync via `history.replaceState` (`e3971db`), guarded by `unit/sales-offline-no-reload-loop.test.ts`. Final-build browser recheck: 0 navigations in 10 s offline. |
| NEW-2 stale install | High, release process | Fixed: `npm ci`, rebuild and full suite rerun (D) |
| NEW-3 test Redis wipe | Low | Fixed: clean-up scoped to the suite's own keys |
| NEW-4 React hydration error #418 | Low | **Open, not triaged.** Not established whether it predates remediation. |
| NEW-5 malformed id / receipt body returns 500 | Low | Fixed: products/receipts 400; suppliers and team ids 404 (`f94c8fc`) |

**Second review summary:**

- **Findings:** 0 Critical, 0 High, 7 Medium, 15 Low, plus Info.
- **SEC verdicts:** 21 FIXED, 7 PARTIAL (SEC-05, 06, 09, 18, 19, 20, 22), 0 NOT FIXED.
- **Round 2:** every Medium and Low was addressed.
- **What remains:**
  - L-C4 (owner decision);
  - L-D2 gitleaks allowlist (needs gitleaks ≥ 8.25);
  - the discount cap and the price-change policy (owner decisions);
  - the admin-pool split (SEC-19);
  - Expo SDK 58 (SEC-05 mobile);
  - the accepted Info items in A.4.

---

## D. Test and build results

All runs on merged tree `d229013`/`f94c8fc` with the real dependency install after `npm ci`.

| Check | Baseline (before remediation, `f1215ec`) | Final (`f94c8fc`) |
|---|---|---|
| Web vitest, full suite | 157 files passed / 6 failed; 22 failing tests | **2983 passed / 22 failed** on `f94c8fc` = exactly the baseline set (see below). Earlier run had 3 extra (`demo-template-login`), a real merge interaction fixed in `d229013` |
| Isolation with `TEST_DB_WIPE=1` | 20/20 | 20/20 |
| Web tsc | 59 errors | **0** |
| ESLint (whole app) | 154 errors / 170 warnings | 152 errors / 175 warnings (+5 warnings, mostly from the new `eslint-config-next` 16.5 rule) |
| `next build` | OK (16.2.3) | OK, **Next.js 16.5.0**, 178 pages |
| Mobile tsc | 0 | 0 |
| Mobile tests | 239/242 (3 failing) | **313/314** (only the pre-existing push-parity test; team-create and _new-validate now pass after the move to tsx) |
| Domain tests | — | 187/187 |
| i18n tests | 2 failing, 36 missing-key lines | 31/33 (same 2 tests), 34 missing-key lines |
| Mobile modules | 1 failing (intent-plugin) | 43/44 (same) |
| npm audit | 6 critical / 15 high / 23 moderate | **0 critical** / 3 high (mobile expo-router, needs Expo SDK 58) / 13 moderate |

**The 22 remaining failures (all pre-existing):**

- isolation without `TEST_DB_WIPE`;
- ai-transcribe ×12;
- notification-center `employee_schedules`;
- collections-fanout ×6;
- collections-vocab ×1;
- sale-alerts ×2.

**Simulator (iPhone 17 Pro Max, merged code):**

- A stale session was signed out and no data from the other account was shown.
- Add-product:
  - Arabic `٢٫٥` as quantity gives the inline "whole number" error;
  - `١٢٫٣٤٥` as price gives the "at most 2 decimals" error;
  - a valid save stored exactly 12.34.
- The mobile display shows money rounded to whole EGP. This is the pre-existing display design and was not changed.

---

## E. Architecture and financial integrity

**Architecture:**

- **Branchless:** unchanged. The server ignores client branch ids; no branch model was introduced.
- **Tenant isolation strengthened:**
  - 0081: `wa_webhook_events` FORCE RLS.
  - 0082: RLS on all 15 uncovered tables, NULLIF guards, split `financial_categories` policies.
  - 0088: no open branch on `tenants`, `tenant_members` and `auth_devices` without a tenant set; named pre-tenant scopes.
  - Every tenant id still comes from server-side identity. The cross-tenant sweep shows no leak.

**Money:**

- Exact to the piaster. Validation rejects bad input; it does not round it.
- No changes to sale, discount, tax, allocation or subscription math (`cart-math.ts` and `recordCartSale` totals untouched).

**Intended behaviour changes for users:**

| Change | Before | Now |
|---|---|---|
| Overpaying on customer / invoice settle and PO payment | Clamped silently | Inline error |
| Percentage discount above 100 | Capped silently by the math | 400 |
| Bulk percentage price change | Rounded to whole EGP, floored at 0 | Exact to the piaster; refused if a result is negative or over the limit |
| AI / CSV import integers | Fractional values truncated | Error |
| Money with more than 2 decimals | Rounded silently by Postgres | 400 |
| Sale void after a partial return | Unreturned units lost | Restocks only unreturned units |
| Sale edit below the returned quantity | Allowed | Refused |
| Cashier price override / backdate / oversell | Allowed | Requires the matching permission (SEC-06) |

**AI pipeline intact:**

- Gemini primary, Groq fallback, model chosen server-side.
- F5 staged writes: HMAC, TTL, atomic consume, permission re-check at confirm, audit, idempotency, rollback.
- Additions only: read-tool gates, central redaction, row-hash import binding, atomic claim and lock.

---

## F. Git and database status

- **Branch:** `security/remediation` @ `f94c8fc`. Working tree clean. 115 commits since `f1215ec`.
- **13 merged branches:**
  - round 1: `security/fin`, `security/db`, `security/auth`, `security/pos`, `security/deps`, `security/int`, `security/offline`;
  - validation: `security/val-server`, `security/val-mobile`, `security/val-web`;
  - round 2: `security/fix-pos`, `security/fix-db`, `security/fix-auth`.
- **Not pushed** at the time of writing. `origin/main` = `1ea2f9f`, which is what production runs. The owner has approved a push to main and a deploy after this report.
- **Migrations added:** 0079–0088, journal contiguous. 0078 is reserved for the owner's pending dedupe work. **Before merging that work it must be renumbered after 0088, with a journal `when` later than 0088's.**
- **Worktrees** under `.worktrees/`:
  - `security` (integration);
  - one per merged branch: `sec-{auth,db,pos,fin,int,offline,deps}`, `val-{server,web,mobile}`, `fix-{auth,pos,db}`;
  - `perf`;
  - `sim` (detached at `9209c83`).

  All can be removed once the push is confirmed.
- **Test databases:** local Docker `matgary_test_*` (for example `matgary_test_sec`, `_rem`, `_auth`, `_db`, `_pos`, `_fin`, `_int`, `_off`, `_deps`, `_vserver`, `_vweb`, `_fauth`, `_fpos`, `_fdb`). Synthetic data only; safe to drop. No shared or production database was written.
- **Owner's files:** the owner's untracked files in the main checkout (`/Users/amrelwany/Dev/matgary`, on `fix/p0-data-integrity`) were not touched.

---

## G. External prerequisites and operator steps

Details are in `infra/OPERATOR-SECURITY-STEPS.md`. No step requires putting a secret in shell history.

| # | Step | Why | When |
|---|---|---|---|
| 1 | **Rotate or revoke the Green API instance token** in the Green API console. Optionally purge it from history afterwards. | SEC-04: the token is still valid and in git history | Owner has deferred WhatsApp/Green API work; do it before Green API is used again (ideally now) |
| 2 | Restrict or delete the old Firebase web key in Google Cloud | Found in history by the full secret scan | Any time |
| 3 | Re-run `npm run db:seed:demo` in production (it rotates the template owner's password to a random value) | M-6: the old value is in history | After deploy |
| 4 | Admin MFA: run `scripts/admin-mfa-enrollment-code.ts <email>` for the bootstrap super admin, then enrol every admin with codes issued out of band | SEC-22 / M-7 | Right after deploy |
| 5 | Run `scripts/seal-totp-secrets.ts` once (try `--dry-run` first) | Seals dormant plaintext TOTP secrets | After deploy |
| 6 | Apply migrations 0079–0088 with `STORO_MIGRATE_DRAINED=1` in a quiet window (early morning Cairo). Then run the verification SQL and smoke test from the runbook. | L-B1: ACCESS EXCLUSIVE locks on about 30 tables | At deploy |
| 7 | nginx: apply `infra/nginx/storo.conf` changes and install `/etc/nginx/cloudflare-geo.conf` (Cloudflare marker, strip `X-Admin-Bypass`, own XFF, 404 for external `/api/cron/`) | SEC-27 | At deploy |
| 8 | Backups: generate an `age` key off-host, set `BACKUP_AGE_RECIPIENT`, then `BACKUP_REQUIRE_ENCRYPTION=1`, then do a restore drill. Consider encrypting or purging existing plaintext dumps on disk and in R2. | Backups contain PII and TOTP data | Soon after deploy |
| 9 | Cloudflare: turn off Rocket Loader, Email Obfuscation and Auto Minify | They inject scripts without the nonce, which the enforced CSP blocks | Before deploy |
| 10 | Remove unused environment variables: `ADMIN_IP_ALLOWLIST_BYPASS_USER`, `CSP_ENFORCE`; remove `DATABASE_URL`/`POSTGRES_PASSWORD` from the app `.env` if nothing else needs them | Hygiene / SEC-19 | At deploy |
| 11 | Live callback tests for Paymob, EasyKash and Meta WhatsApp; confirm the EasyKash inquiry format | SEC-16, SEC-17, M-5, SEC-01 live path | When providers go live (payment work currently skipped) |
| 12 | Admin pool split: move `/admin` and `/api/admin/*` to a separate service that alone holds `ADMIN_DATABASE_URL` | SEC-19 residual | Owner decision |
| 13 | Physical devices: Arabic keypads (digits, `٫`), minus key on signed fields, OTP autofill, RTL inline errors with VoiceOver/TalkBack, double-tap on slow Android, mobile product thumbnails with a bearer header | Validation and mobile items not testable in a simulator | Before the mobile release |
| 14 | Upgrade the CI gitleaks image to ≥ 8.25 and scope the test-path allowlist with `targetRules` | L-D2 residual | Next CI change |
| 15 | Rerun the `sec/r2` PoCs, plus the offline `/sales` browser check, on the deployed or final build | Done on the final build locally; repeat against production after deploy | Right after deploy |

**Production preflight, already done (read-only, 2026-12-07):**

- production runs `1ea2f9f` (= old main) and is healthy;
- the app connects as `matgary_app`;
- `ADMIN_DB_PASSWORD` is set;
- cdn.sheetjs.com is reachable from the server.

---

## H. Final security closure decision

**Decision: Remediation complete, external prerequisites outstanding.**

**Why "remediation complete":**

- All 28 audit findings and all 7 Medium and 15 Low second-review findings are closed in code with regression tests, or are explicitly recorded as owner decisions or external steps.
- No Critical or High finding remains open in code.
- Tests show no regression against the baseline: the 22 remaining failures are the pre-existing set; tsc is 0; `next build` succeeds on 16.5.0; npm audit shows 0 critical.

**Why the other options do not fit:**

- **Not "ready for staging security validation" or "ready for production security review"**, because these are still outstanding:
  - the Green API token is not rotated (SEC-04);
  - admin MFA enrolment, TOTP sealing and the demo password rotation are operator steps;
  - nginx and Cloudflare changes are not yet applied;
  - backup encryption is not yet enabled;
  - live provider callbacks, production nginx/DB roles and enforced CSP over https are verified only after deploy.
- **Not "incomplete"**, because no code-side work from either review is left undone.

---

## Owner decisions (open)

1. Maximum discount per staff level, or a discount-above-X permission. Discounts are audited today, not capped.
2. Whether the supervisor preset keeps `manage_inventory`, and whether list-price changes by non-owners need `override_price` or approval.
3. Whether `view_profit` without `view_cost` should still show COGS and gross profit (L-C4).
4. The 2 h price-change-near-sale window, and the 72 h backdate window.
5. Offline held-sale policy: a signed catalogue snapshot, or server-side "pending owner review" booking.
6. Payroll self-adjustment (bonus or deduction for yourself).
7. Rename `middleware.ts` to `proxy.ts` (moves the gate from the edge to the Node runtime).
8. Expo SDK 58 upgrade (clears the 3 remaining high advisories).
9. Sentry 11 migration (clears the build-plugin moderates).
10. An `npm audit` CI gate (scope it to web, or allowlist the expo-router chain).
11. The 21 validation business rules in section B.
12. Also pending: the admin-pool service split (SEC-19), where admin MFA alerts should go, and the admin `TOTP_REQUIRED` response distinction.
