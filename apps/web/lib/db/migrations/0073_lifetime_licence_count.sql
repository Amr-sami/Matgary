-- Count of founder lifetime licences sold, across all stores.
--
-- subscriptions is RLS-scoped per tenant, so the checkout route (running as
-- the tenant role) cannot count other stores' rows. This SECURITY DEFINER
-- function returns only the number — no tenant data leaks.

CREATE OR REPLACE FUNCTION lifetime_licences_sold() RETURNS integer
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path = public
AS $$
    SELECT count(*)::integer FROM subscriptions WHERE plan = 'lifetime' AND status = 'active'
$$;
