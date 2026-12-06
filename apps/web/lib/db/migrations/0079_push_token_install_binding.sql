-- SEC-28 (A2-14) — push-token re-ownership must be device-bound.
--
-- POST /api/v1/devices/push-token used to re-own an Expo token from ANY
-- user / tenant that presented it (ON CONFLICT DO UPDATE, plus the
-- SECURITY DEFINER push_token_reown for the cross-tenant case). Whoever
-- learned a device's token could silently take it over: the victim stopped
-- receiving their pushes and started receiving the attacker's.
--
-- A token row now records the app install it was registered from
-- (`install_id`, taken server-side from the caller's auth_devices row —
-- never from the request body). Ownership moves to another user only when
-- the claim comes from that SAME install (the legitimate shared-tablet /
-- staff-signs-out-owner-signs-in case). Legacy rows (install_id NULL,
-- registered before this migration) can still be claimed once by a caller
-- with a known install, which binds them; the app re-registers on every
-- launch, so legacy rows converge quickly.
--
-- push_token_claim is the single, RLS-blind statement that decides this. It
-- is SECURITY DEFINER (it must see a row another tenant registered) and is
-- only ever called with server-derived arguments.

ALTER TABLE "push_tokens" ADD COLUMN IF NOT EXISTS "install_id" TEXT;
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
BEGIN
  SELECT * INTO cur FROM push_tokens WHERE expo_token = p_token FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO push_tokens (tenant_id, user_id, expo_token, platform, device_name, install_id, last_seen_at, disabled_at)
    VALUES (p_tenant_id, p_user_id, p_token, p_platform, p_device_name, p_install_id, now(), NULL)
    ON CONFLICT (expo_token) DO NOTHING;
    IF FOUND THEN
      RETURN 'created';
    END IF;
    -- Lost an insert race: decide against the row that won.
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

  -- Another user holds it: only the same physical install may take it over.
  IF p_install_id IS NOT NULL AND (cur.install_id IS NULL OR cur.install_id = p_install_id) THEN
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
  END IF;

  RETURN 'refused';
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION push_token_claim(TEXT, UUID, UUID, TEXT, TEXT, TEXT) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION push_token_claim(TEXT, UUID, UUID, TEXT, TEXT, TEXT) TO matgary_app;
--> statement-breakpoint
-- The unbound re-own path is gone; nothing may call it any more.
REVOKE ALL ON FUNCTION push_token_reown(TEXT, UUID, UUID, TEXT, TEXT) FROM matgary_app;
