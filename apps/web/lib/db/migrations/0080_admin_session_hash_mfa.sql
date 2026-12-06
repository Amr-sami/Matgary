-- SEC-22 — platform-admin session hardening.
--
-- 1. admin_sessions.session_token now stores the SHA-256 (hex) of the cookie
--    value, never the bearer secret itself: a read of this table (backup,
--    SQL injection elsewhere, a support query) no longer yields a usable
--    admin session. Existing rows are hashed IN PLACE, so every admin who is
--    signed in right now stays signed in (the app hashes the cookie before
--    the lookup). Idempotent: a value that already looks like a hex SHA-256
--    is left alone (raw tokens are 43-char base64url, never 64 hex chars).
--
-- 2. admin_sessions.mfa_verified_at — set when the session was created with
--    a verified TOTP code (or right after the admin enrolled one in it).
--    A session without it can reach ONLY the MFA enrolment endpoints, so an
--    existing admin with no authenticator yet is not locked out: they sign
--    in with the password and are walked through enrolment before any admin
--    API answers. Existing sessions start unverified.

UPDATE "admin_sessions"
   SET "session_token" = encode(sha256(convert_to("session_token", 'UTF8')), 'hex')
 WHERE "session_token" !~ '^[0-9a-f]{64}$';
--> statement-breakpoint
ALTER TABLE "admin_sessions" ADD COLUMN IF NOT EXISTS "mfa_verified_at" TIMESTAMPTZ;
