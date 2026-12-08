-- ============================================================================
-- MIGRATION 002: Remove Passenger Role Claim, Admin Users RPC (with auth.users email),
-- User Blocking, Phone Column, and Secure Admin Actions
-- Idempotent: safe to re-run in Supabase SQL Editor.
-- Run order: 2nd (after 001_trip_events_and_crowd.sql).
-- ============================================================================

-- 1. Extend profiles with phone and blocked status (email is joined safely via SECURITY DEFINER admin RPC)
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS phone text,
  ADD COLUMN IF NOT EXISTS blocked boolean NOT NULL DEFAULT false;

-- Helper returning caller's blocked flag so RLS prevents self-unblocking or role escalation
CREATE OR REPLACE FUNCTION public.my_blocked() RETURNS boolean
LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public AS $$
  SELECT coalesce((SELECT blocked FROM public.profiles WHERE id = auth.uid()), false)
$$;

-- Tighten profiles RLS: users can never change their own role or blocked flag
DROP POLICY IF EXISTS "profiles update own" ON public.profiles;
CREATE POLICY "profiles update own" ON public.profiles
  FOR UPDATE
  USING (id = auth.uid())
  WITH CHECK (
    id = auth.uid()
    AND role = public.my_role()
    AND blocked = public.my_blocked()
  );

-- Update handle_new_user trigger to store phone if supplied at sign-up (role always stays 'passenger')
CREATE OR REPLACE FUNCTION public.handle_new_user() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.profiles(id, role, full_name, phone)
  VALUES (
    new.id,
    'passenger',
    coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)),
    nullif(trim(coalesce(new.raw_user_meta_data->>'phone', '')), '')
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN new;
END $$;

-- 2. Remove passenger self-promotion claim_driver_role RPC (drivers are created only via atomic driver sign-up in 003)
DROP FUNCTION IF EXISTS public.claim_driver_role(text);
DROP FUNCTION IF EXISTS public.claim_driver_role(text, text, uuid);

-- 3. SECURITY DEFINER Admin RPC: List users with auth.users email, last_sign_in_at, driver bus, and activity counts
CREATE OR REPLACE FUNCTION public.admin_list_users(
  p_role text DEFAULT NULL,
  p_search text DEFAULT NULL,
  p_limit int DEFAULT 200,
  p_offset int DEFAULT 0
)
RETURNS TABLE (
  id uuid,
  email text,
  full_name text,
  phone text,
  role text,
  lang text,
  blocked boolean,
  created_at timestamptz,
  last_sign_in_at timestamptz,
  driver_id uuid,
  bus_id uuid,
  bus_reg_no text,
  bus_route_code text,
  saved_trips_count bigint,
  complaints_count bigint,
  trips_count bigint,
  last_trip_at timestamptz,
  delay_count bigint,
  breakdown_count bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_search text := nullif(lower(trim(coalesce(p_search, ''))), '');
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    au.email::text,
    p.full_name,
    coalesce(nullif(p.phone, ''), d.phone) AS phone,
    p.role,
    p.lang,
    coalesce(p.blocked, false) AS blocked,
    p.created_at,
    au.last_sign_in_at,
    d.id AS driver_id,
    d.bus_id,
    b.reg_no AS bus_reg_no,
    r.code AS bus_route_code,
    (SELECT count(*) FROM public.saved_trips st WHERE st.user_id = p.id)::bigint AS saved_trips_count,
    (SELECT count(*) FROM public.complaints c WHERE c.user_id = p.id)::bigint AS complaints_count,
    (SELECT count(*) FROM public.trips t WHERE t.driver_id = d.id)::bigint AS trips_count,
    (SELECT max(t.started_at) FROM public.trips t WHERE t.driver_id = d.id) AS last_trip_at,
    (
      SELECT count(*)
      FROM public.trips t
      WHERE t.driver_id = d.id
        AND (
          t.status = 'delayed'
          OR EXISTS (SELECT 1 FROM public.trip_events te WHERE te.trip_id = t.id AND te.event_type = 'delayed')
        )
    )::bigint AS delay_count,
    (
      SELECT count(*)
      FROM public.trips t
      WHERE t.driver_id = d.id
        AND (
          t.status = 'breakdown'
          OR EXISTS (SELECT 1 FROM public.trip_events te WHERE te.trip_id = t.id AND te.event_type = 'breakdown')
        )
    )::bigint AS breakdown_count
  FROM public.profiles p
  LEFT JOIN auth.users au ON au.id = p.id
  LEFT JOIN public.drivers d ON d.profile_id = p.id
  LEFT JOIN public.buses b ON b.id = d.bus_id
  LEFT JOIN public.routes r ON r.id = b.route_id
  WHERE (p_role IS NULL OR p_role = 'all' OR p.role = p_role)
    AND (
      v_search IS NULL
      OR lower(coalesce(p.full_name, '')) LIKE '%' || v_search || '%'
      OR lower(coalesce(au.email::text, '')) LIKE '%' || v_search || '%'
      OR lower(coalesce(b.reg_no, '')) LIKE '%' || v_search || '%'
      OR lower(coalesce(p.phone, d.phone, '')) LIKE '%' || v_search || '%'
    )
  ORDER BY p.created_at DESC
  LIMIT greatest(1, least(coalesce(p_limit, 200), 500))
  OFFSET greatest(0, coalesce(p_offset, 0));
END $$;

GRANT EXECUTE ON FUNCTION public.admin_list_users(text, text, int, int) TO authenticated;

-- 4. Admin RPC: Block or unblock a user (cannot block self), writes audit log
CREATE OR REPLACE FUNCTION public.admin_set_user_blocked(p_user_id uuid, p_blocked boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF p_user_id = auth.uid() THEN RAISE EXCEPTION 'cannot_block_self'; END IF;

  UPDATE public.profiles SET blocked = coalesce(p_blocked, false) WHERE id = p_user_id;

  INSERT INTO public.audit_logs(actor_id, action, entity, entity_id)
  VALUES (
    auth.uid(),
    CASE WHEN p_blocked THEN 'BLOCK_USER' ELSE 'UNBLOCK_USER' END,
    'profiles',
    p_user_id::text
  );
END $$;

GRANT EXECUTE ON FUNCTION public.admin_set_user_blocked(uuid, boolean) TO authenticated;

-- 5. Admin RPC: Update user role and optional driver bus (with self-demotion guard and audit log)
CREATE OR REPLACE FUNCTION public.admin_update_user_role(
  p_user_id uuid,
  p_role text,
  p_bus_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'forbidden'; END IF;
  IF p_role NOT IN ('passenger', 'driver', 'admin') THEN RAISE EXCEPTION 'invalid_role'; END IF;
  IF p_user_id = auth.uid() AND p_role <> 'admin' THEN
    RAISE EXCEPTION 'cannot_demote_self';
  END IF;

  UPDATE public.profiles SET role = p_role WHERE id = p_user_id;

  IF p_role = 'driver' THEN
    IF p_bus_id IS NOT NULL THEN
      -- Ensure another driver is not currently holding p_bus_id
      UPDATE public.drivers SET bus_id = NULL WHERE bus_id = p_bus_id AND profile_id <> p_user_id;
    END IF;
    INSERT INTO public.drivers(profile_id, bus_id)
    VALUES (p_user_id, p_bus_id)
    ON CONFLICT (profile_id) DO UPDATE SET bus_id = p_bus_id;
  END IF;

  INSERT INTO public.audit_logs(actor_id, action, entity, entity_id)
  VALUES (auth.uid(), 'ROLE_' || upper(p_role), 'profiles', p_user_id::text);
END $$;

GRANT EXECUTE ON FUNCTION public.admin_update_user_role(uuid, text, uuid) TO authenticated;

-- 6. Admin RPC: Unlink or relink a driver's bus with audit log
CREATE OR REPLACE FUNCTION public.admin_assign_driver_bus(
  p_profile_id uuid,
  p_bus_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT public.is_admin() THEN RAISE EXCEPTION 'forbidden'; END IF;

  IF p_bus_id IS NOT NULL THEN
    -- Clear bus from any previous driver first so bus has at most 1 active driver
    UPDATE public.drivers SET bus_id = NULL WHERE bus_id = p_bus_id AND profile_id <> p_profile_id;
  END IF;

  INSERT INTO public.drivers(profile_id, bus_id)
  VALUES (p_profile_id, p_bus_id)
  ON CONFLICT (profile_id) DO UPDATE SET bus_id = p_bus_id;

  INSERT INTO public.audit_logs(actor_id, action, entity, entity_id)
  VALUES (
    auth.uid(),
    CASE WHEN p_bus_id IS NULL THEN 'UNLINK_BUS' ELSE 'RELINK_BUS' END,
    'drivers',
    p_profile_id::text
  );
END $$;

GRANT EXECUTE ON FUNCTION public.admin_assign_driver_bus(uuid, uuid) TO authenticated;
