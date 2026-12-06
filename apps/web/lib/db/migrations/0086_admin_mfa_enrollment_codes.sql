-- 0086 — auth round 2 (second review M-7, L-A3).
--
-- 1. M-7 — platform-admin MFA first enrolment is no longer trust-on-first-use.
--    A password-only admin session could enrol ITS OWN authenticator, so
--    whoever held an un-enrolled admin's password (a new admin's temp
--    password, the bootstrap admin, an admin reset after a lost device) got a
--    full-power admin and locked the real one out. Enrolment now also needs a
--    one-time ENROLMENT CODE that only an MFA-verified super_admin can issue
--    for that admin (/admin/admins), or the operator CLI on the server
--    (scripts/admin-mfa-enrollment-code.ts) for the very first one.
--    Codes are stored as SHA-256 only, expire (60 min), are single use, and
--    issuing a new one revokes the admin's outstanding ones. Admins who have
--    already enrolled are unaffected.
--
-- 2. L-A3 — push_token_claim: a push token held by ANOTHER user is taken
--    over only from the same install AND only once the previous holder is no
--    longer signed in there (their token row disabled by logout, or no live
--    auth_devices row for that install). A legacy row with no install id is
--    never claimed across users while its holder still uses it. The install
--    id is client-chosen at login, so "same install" alone let anyone who
--    learned both a victim's push token and install id take the token over.
--
-- Safe on a populated DB: a new empty table and a function replacement; no
-- rewrite, no lock on a hot table.

CREATE TABLE IF NOT EXISTS "admin_mfa_enrollment_codes" (
  "id"                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  "admin_id"           UUID NOT NULL REFERENCES "admins"("id") ON DELETE CASCADE,
  "code_hash"          TEXT NOT NULL UNIQUE,
  "issued_by_admin_id" UUID REFERENCES "admins"("id") ON DELETE SET NULL,
  "issued_via"         TEXT NOT NULL CHECK ("issued_via" IN ('admin', 'cli')),
  "expires_at"         TIMESTAMPTZ NOT NULL,
  "used_at"            TIMESTAMPTZ,
  "revoked_at"         TIMESTAMPTZ,
  "created_at"         TIMESTAMPTZ NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "admin_mfa_enrollment_codes_open_idx"
  ON "admin_mfa_enrollment_codes" ("admin_id")
  WHERE "used_at" IS NULL AND "revoked_at" IS NULL;
--> statement-breakpoint
-- Admin plane only (same policy as 0084 for the other admin tables).
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'matgary_app') THEN
    REVOKE ALL ON TABLE "admin_mfa_enrollment_codes" FROM matgary_app;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'matgary_admin') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "admin_mfa_enrollment_codes" TO matgary_admin;
  END IF;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION push_token_claim(
  p_token       TEXT,
  p_tenant_id   UUID,
  p_user_id     UUID,
  p_platform    TEXT,
  p_device_name TEXT,
  p_install_id  TEXT
) RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  cur push_tokens%ROWTYPE;
  holder_live BOOLEAN;
BEGIN
  SELECT * INTO cur FROM push_tokens WHERE expo_token = p_token FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO push_tokens (tenant_id, user_id, expo_token, platform, device_name, install_id, last_seen_at, disabled_at)
    VALUES (p_tenant_id, p_user_id, p_token, p_platform, p_device_name, p_install_id, now(), NULL)
    ON CONFLICT (expo_token) DO NOTHING;
    IF FOUND THEN
      RETURN 'created';
    END IF;
    SELECT * INTO cur FROM push_tokens WHERE expo_token = p_token FOR UPDATE;
  END IF;

  IF cur.user_id = p_user_id THEN
    UPDATE push_tokens
       SET tenant_id    = p_tenant_id,
           platform     = p_platform,
           device_name  = COALESCE(p_device_name, cur.device_name),
           install_id   = COALESCE(cur.install_id, p_install_id),
           last_seen_at = now(),
           disabled_at  = NULL
     WHERE id = cur.id;
    RETURN 'refreshed';
  END IF;

  -- Another user holds it. Never without a server-derived install id.
  IF p_install_id IS NULL THEN
    RETURN 'refused';
  END IF;

  IF cur.install_id IS NULL THEN
    -- Legacy row: only once its holder stopped using it (logout disables).
    IF cur.disabled_at IS NULL THEN
      RETURN 'refused';
    END IF;
  ELSE
    IF cur.install_id <> p_install_id THEN
      RETURN 'refused';
    END IF;
    -- Same install: the previous holder must no longer be signed in there.
    IF cur.disabled_at IS NULL THEN
      SELECT EXISTS (
        SELECT 1 FROM auth_devices d
         WHERE d.user_id = cur.user_id
           AND d.install_id = cur.install_id
           AND d.revoked_at IS NULL
           AND d.expires_at > now()
      ) INTO holder_live;
      IF holder_live THEN
        RETURN 'refused';
      END IF;
    END IF;
  END IF;

  UPDATE push_tokens
     SET tenant_id    = p_tenant_id,
         user_id      = p_user_id,
         platform     = p_platform,
         device_name  = COALESCE(p_device_name, cur.device_name),
         install_id   = p_install_id,
         last_seen_at = now(),
         disabled_at  = NULL
   WHERE id = cur.id;
  RETURN 'reowned';
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION push_token_claim(TEXT, UUID, UUID, TEXT, TEXT, TEXT) FROM PUBLIC;
--> statement-breakpoint
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'matgary_app') THEN
    GRANT EXECUTE ON FUNCTION push_token_claim(TEXT, UUID, UUID, TEXT, TEXT, TEXT) TO matgary_app;
  END IF;
END $$;
