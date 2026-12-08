-- ============================================================================
-- Migration 003: Normalized Unique Bus Registration + Atomic Driver Sign-Up
-- ============================================================================
-- Idempotent migration. Run in Supabase SQL Editor AFTER 001 and 002.
-- Schema alignment:
--   - buses(id, reg_no, route_id, active)
--   - drivers(id, profile_id, bus_id, phone)
--   - trips(id, bus_id, driver_id -> drivers.id, ...)
--   - audit_logs(actor_id, action, entity, entity_id)
-- Does NOT auto-delete any existing buses or accounts.
-- If duplicate normalized bus registration numbers already exist, surfaces them
-- in public.admin_duplicate_buses so admins can review and merge them cleanly.
-- ============================================================================

-- 1. Normalized Bus Registration Column & Trigger ----------------------------
ALTER TABLE public.buses
  ADD COLUMN IF NOT EXISTS reg_no_normalized text;

CREATE OR REPLACE FUNCTION public.normalize_bus_reg(p_reg text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT upper(regexp_replace(coalesce(p_reg, ''), '[^A-Za-z0-9]', '', 'g'));
$$;

CREATE OR REPLACE FUNCTION public.sync_bus_reg_no_normalized()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.reg_no := upper(regexp_replace(coalesce(NEW.reg_no, ''), '\s+', ' ', 'g'));
  NEW.reg_no := trim(NEW.reg_no);
  NEW.reg_no_normalized := public.normalize_bus_reg(NEW.reg_no);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_buses_sync_normalized ON public.buses;
CREATE TRIGGER trg_buses_sync_normalized
  BEFORE INSERT OR UPDATE OF reg_no ON public.buses
  FOR EACH ROW
  EXECUTE FUNCTION public.sync_bus_reg_no_normalized();

-- Backfill existing rows
UPDATE public.buses
SET reg_no_normalized = public.normalize_bus_reg(reg_no)
WHERE reg_no_normalized IS NULL
   OR reg_no_normalized <> public.normalize_bus_reg(reg_no);

-- Admin review view for duplicate normalized bus registrations
CREATE OR REPLACE VIEW public.admin_duplicate_buses AS
SELECT
  b.reg_no_normalized,
  count(*) AS duplicate_count,
  jsonb_agg(
    jsonb_build_object(
      'id', b.id,
      'reg_no', b.reg_no,
      'route_id', b.route_id,
      'active', b.active,
      'driver_id', d.id,
      'driver_profile_id', d.profile_id,
      'driver_name', p.full_name
    ) ORDER BY (d.id IS NOT NULL) DESC, b.id ASC
  ) AS buses
FROM public.buses b
LEFT JOIN public.drivers d ON d.bus_id = b.id
LEFT JOIN public.profiles p ON p.id = d.profile_id
WHERE b.reg_no_normalized IS NOT NULL
  AND length(b.reg_no_normalized) > 0
GROUP BY b.reg_no_normalized
HAVING count(*) > 1;

-- Enforce unique normalized index ONLY when no duplicates exist yet
DO $$
DECLARE
  v_dup_count integer := 0;
BEGIN
  SELECT count(*) INTO v_dup_count FROM public.admin_duplicate_buses;
  IF v_dup_count = 0 THEN
    EXECUTE 'CREATE UNIQUE INDEX IF NOT EXISTS idx_buses_reg_no_normalized_unique ON public.buses (reg_no_normalized) WHERE reg_no_normalized IS NOT NULL AND length(reg_no_normalized) > 0';
  ELSE
    RAISE NOTICE 'Found % duplicate bus registration groups in public.admin_duplicate_buses. Merge them in Admin -> Fleet Management to activate the unique constraint.', v_dup_count;
  END IF;
END $$;

-- Admin RPC to merge/remove a duplicate bus row safely & activate unique index
CREATE OR REPLACE FUNCTION public.admin_merge_duplicate_buses(
  p_keep_bus_id uuid,
  p_remove_bus_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_keep public.buses%ROWTYPE;
  v_remove public.buses%ROWTYPE;
  v_keep_has_driver boolean := false;
  v_dup_left integer := 0;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'Forbidden: admin access required';
  END IF;

  IF p_keep_bus_id IS NULL OR p_remove_bus_id IS NULL OR p_keep_bus_id = p_remove_bus_id THEN
    RAISE EXCEPTION 'Two distinct bus IDs are required';
  END IF;

  SELECT * INTO v_keep FROM public.buses WHERE id = p_keep_bus_id;
  SELECT * INTO v_remove FROM public.buses WHERE id = p_remove_bus_id;

  IF v_keep.id IS NULL OR v_remove.id IS NULL THEN
    RAISE EXCEPTION 'Bus record not found';
  END IF;

  SELECT EXISTS(SELECT 1 FROM public.drivers WHERE bus_id = p_keep_bus_id)
  INTO v_keep_has_driver;

  IF NOT v_keep_has_driver THEN
    UPDATE public.drivers SET bus_id = p_keep_bus_id WHERE bus_id = p_remove_bus_id;
  ELSE
    UPDATE public.drivers SET bus_id = NULL WHERE bus_id = p_remove_bus_id;
  END IF;

  IF v_keep.route_id IS NULL AND v_remove.route_id IS NOT NULL THEN
    UPDATE public.buses SET route_id = v_remove.route_id WHERE id = p_keep_bus_id;
  END IF;

  -- Reassign trip references to kept bus
  UPDATE public.trips
  SET bus_id = p_keep_bus_id
  WHERE bus_id = p_remove_bus_id;

  -- Delete duplicate bus
  DELETE FROM public.buses WHERE id = p_remove_bus_id;

  -- Activate unique index if all duplicates are now resolved
  SELECT count(*) INTO v_dup_left FROM public.admin_duplicate_buses;
  IF v_dup_left = 0 THEN
    EXECUTE 'CREATE UNIQUE INDEX IF NOT EXISTS idx_buses_reg_no_normalized_unique ON public.buses (reg_no_normalized) WHERE reg_no_normalized IS NOT NULL AND length(reg_no_normalized) > 0';
  END IF;

  INSERT INTO public.audit_logs (actor_id, action, entity, entity_id)
  VALUES (
    auth.uid(),
    'MERGE_DUPLICATE_BUSES',
    'buses',
    p_keep_bus_id::text
  );

  RETURN jsonb_build_object('ok', true, 'duplicates_remaining', v_dup_left);
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_merge_duplicate_buses(uuid, uuid) TO authenticated;

-- 2. Bus Availability Check RPC (Masked Owner Privacy) ---------------------
CREATE OR REPLACE FUNCTION public.check_bus_availability(
  p_reg_no text,
  p_exclude_driver_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_norm text := public.normalize_bus_reg(p_reg_no);
  v_bus record;
  v_owner_name text;
  v_masked text;
  v_first_word text;
BEGIN
  IF length(v_norm) < 4 THEN
    RETURN jsonb_build_object('status', 'invalid', 'normalized', v_norm);
  END IF;

  SELECT
    b.id,
    b.reg_no,
    b.reg_no_normalized,
    b.route_id,
    r.code AS route_code,
    r.name_en AS route_name_en,
    d.profile_id AS owner_profile_id,
    p.full_name AS driver_name
  INTO v_bus
  FROM public.buses b
  LEFT JOIN public.routes r ON r.id = b.route_id
  LEFT JOIN public.drivers d ON d.bus_id = b.id
  LEFT JOIN public.profiles p ON p.id = d.profile_id
  WHERE b.reg_no_normalized = v_norm
  ORDER BY (d.id IS NOT NULL) DESC, b.id ASC
  LIMIT 1;

  IF v_bus.id IS NULL THEN
    RETURN jsonb_build_object(
      'status', 'free',
      'normalized', v_norm,
      'bus', NULL,
      'masked_driver', NULL
    );
  END IF;

  IF v_bus.owner_profile_id IS NULL OR (p_exclude_driver_id IS NOT NULL AND v_bus.owner_profile_id = p_exclude_driver_id) THEN
    RETURN jsonb_build_object(
      'status', CASE WHEN v_bus.owner_profile_id IS NULL THEN 'unassigned' ELSE 'owned_by_self' END,
      'normalized', v_norm,
      'bus', jsonb_build_object(
        'id', v_bus.id,
        'reg_no', v_bus.reg_no,
        'route_id', v_bus.route_id,
        'route_code', v_bus.route_code,
        'route_name_en', v_bus.route_name_en
      ),
      'masked_driver', NULL
    );
  END IF;

  v_owner_name := trim(coalesce(v_bus.driver_name, ''));
  v_first_word := split_part(v_owner_name, ' ', 1);
  IF length(v_first_word) <= 2 THEN
    v_masked := coalesce(nullif(v_first_word, ''), 'An') || '****';
  ELSE
    v_masked := substr(v_first_word, 1, 2) || '****';
  END IF;

  RETURN jsonb_build_object(
    'status', 'taken',
    'normalized', v_norm,
    'bus', jsonb_build_object(
      'id', v_bus.id,
      'reg_no', v_bus.reg_no,
      'route_id', v_bus.route_id,
      'route_code', v_bus.route_code
    ),
    'masked_driver', v_masked
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.check_bus_availability(text, uuid) TO anon, authenticated;

-- 3. Update set_my_bus to use normalized matching & write reg_no_normalized
DROP FUNCTION IF EXISTS public.set_my_bus(text, uuid);
CREATE OR REPLACE FUNCTION public.set_my_bus(
  p_reg_no text,
  p_route_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_user_id uuid;
  v_norm_reg text;
  v_bus_id uuid;
  v_assigned_driver_profile uuid;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('status', 'login_required');
  END IF;

  v_norm_reg := public.normalize_bus_reg(p_reg_no);
  IF length(v_norm_reg) = 0 THEN
    RETURN jsonb_build_object('status', 'bus_required');
  END IF;

  SELECT id INTO v_bus_id
  FROM public.buses
  WHERE reg_no_normalized = v_norm_reg
  LIMIT 1;

  IF v_bus_id IS NOT NULL THEN
    SELECT profile_id INTO v_assigned_driver_profile
    FROM public.drivers
    WHERE bus_id = v_bus_id AND profile_id <> v_user_id
    LIMIT 1;

    IF v_assigned_driver_profile IS NOT NULL THEN
      RETURN jsonb_build_object('status', 'bus_taken', 'message', 'This bus registration is already assigned to another driver.');
    END IF;

    IF p_route_id IS NOT NULL THEN
      UPDATE public.buses
      SET route_id = coalesce(route_id, p_route_id)
      WHERE id = v_bus_id;
    END IF;
  ELSE
    INSERT INTO public.buses (reg_no, reg_no_normalized, route_id, active)
    VALUES (v_norm_reg, v_norm_reg, p_route_id, true)
    RETURNING id INTO v_bus_id;
  END IF;

  INSERT INTO public.drivers (profile_id, bus_id)
  VALUES (v_user_id, v_bus_id)
  ON CONFLICT (profile_id) DO UPDATE
  SET bus_id = v_bus_id;

  RETURN jsonb_build_object('status', 'ok', 'bus_id', v_bus_id, 'reg_no', v_norm_reg);
END;
$$;

GRANT EXECUTE ON FUNCTION public.set_my_bus(text, uuid) TO authenticated;

-- 4. Atomic Driver Sign-Up Precheck, Completion & Rollback -------------------
CREATE TABLE IF NOT EXISTS public.driver_signup_precheck_attempts (
  email_key text PRIMARY KEY,
  failed_attempts integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  last_attempt_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.driver_signup_precheck_attempts ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.driver_signup_tokens (
  token uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL,
  bus_reg_no text NOT NULL,
  bus_reg_normalized text NOT NULL,
  route_id uuid REFERENCES public.routes(id) ON DELETE SET NULL,
  full_name text,
  phone text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '15 minutes'),
  used_at timestamptz
);

ALTER TABLE public.driver_signup_tokens ENABLE ROW LEVEL SECURITY;

-- Step A: Verify driver key, bus uniqueness & issue single-use token BEFORE auth.signUp()
CREATE OR REPLACE FUNCTION public.verify_driver_signup_prereqs(
  p_email text,
  p_driver_key text,
  p_bus_reg_no text,
  p_route_id uuid DEFAULT NULL,
  p_full_name text DEFAULT NULL,
  p_phone text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_email_key text := lower(trim(coalesce(p_email, '')));
  v_norm_bus text := public.normalize_bus_reg(p_bus_reg_no);
  v_active_key text;
  v_locked_until timestamptz;
  v_failed integer := 0;
  v_now timestamptz := now();
  v_taken_driver_id uuid;
  v_token uuid;
BEGIN
  IF length(v_email_key) < 3 OR position('@' IN v_email_key) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'invalid_email', 'error', 'Enter a valid email address.');
  END IF;

  IF length(v_norm_bus) < 6 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'invalid_bus_reg', 'error', 'Enter a valid bus registration number.');
  END IF;

  -- Check rate limit on precheck attempts for this email
  SELECT locked_until, failed_attempts
  INTO v_locked_until, v_failed
  FROM public.driver_signup_precheck_attempts
  WHERE email_key = v_email_key;

  IF v_locked_until IS NOT NULL AND v_locked_until > v_now THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'rate_limited',
      'error', 'Too many failed driver key attempts. Please wait 15 minutes.'
    );
  END IF;

  -- Verify driver key against driver_signup_config
  SELECT driver_key INTO v_active_key
  FROM public.driver_signup_config
  WHERE is_active = true
  ORDER BY created_at DESC
  LIMIT 1;

  IF v_active_key IS NULL OR length(trim(v_active_key)) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'not_configured', 'error', 'Driver key is not configured.');
  END IF;

  IF trim(coalesce(p_driver_key, '')) <> trim(v_active_key) THEN
    v_failed := coalesce(v_failed, 0) + 1;
    INSERT INTO public.driver_signup_precheck_attempts (email_key, failed_attempts, locked_until, last_attempt_at)
    VALUES (
      v_email_key,
      v_failed,
      CASE WHEN v_failed >= 5 THEN v_now + interval '15 minutes' ELSE NULL END,
      v_now
    )
    ON CONFLICT (email_key) DO UPDATE
    SET failed_attempts = v_failed,
        locked_until = CASE WHEN v_failed >= 5 THEN v_now + interval '15 minutes' ELSE NULL END,
        last_attempt_at = v_now;

    RETURN jsonb_build_object(
      'ok', false,
      'code', CASE WHEN v_failed >= 5 THEN 'rate_limited' ELSE 'invalid_driver_key' END,
      'error', CASE WHEN v_failed >= 5 THEN 'Too many failed driver key attempts. Please wait 15 minutes.' ELSE 'Invalid driver secret key.' END
    );
  END IF;

  -- Valid key -> reset failure counter
  DELETE FROM public.driver_signup_precheck_attempts WHERE email_key = v_email_key;

  -- Ensure normalized bus is not already owned by another driver (via drivers.bus_id)
  SELECT d.id
  INTO v_taken_driver_id
  FROM public.buses b
  JOIN public.drivers d ON d.bus_id = b.id
  WHERE b.reg_no_normalized = v_norm_bus
  LIMIT 1;

  IF v_taken_driver_id IS NOT NULL THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'bus_taken',
      'error', 'This bus registration number is already assigned to another driver.'
    );
  END IF;

  -- Clean expired unused tokens older than 1 day
  DELETE FROM public.driver_signup_tokens WHERE expires_at < v_now - interval '1 day';

  INSERT INTO public.driver_signup_tokens (
    email, bus_reg_no, bus_reg_normalized, route_id, full_name, phone
  )
  VALUES (
    v_email_key,
    v_norm_bus,
    v_norm_bus,
    p_route_id,
    nullif(trim(coalesce(p_full_name, '')), ''),
    nullif(trim(coalesce(p_phone, '')), '')
  )
  RETURNING token INTO v_token;

  RETURN jsonb_build_object('ok', true, 'token', v_token, 'bus_reg_normalized', v_norm_bus);
END;
$$;

GRANT EXECUTE ON FUNCTION public.verify_driver_signup_prereqs(text, text, text, uuid, text, text) TO anon, authenticated;

-- Step B: Complete driver promotion + bus link atomically right after auth.signUp()
CREATE OR REPLACE FUNCTION public.complete_driver_signup(
  p_token uuid,
  p_phone text DEFAULT NULL,
  p_full_name text DEFAULT NULL,
  p_user_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_tok public.driver_signup_tokens%ROWTYPE;
  v_target_uid uuid;
  v_user_email text;
  v_user_created timestamptz;
  v_existing_bus public.buses%ROWTYPE;
  v_owner_profile uuid;
  v_bus_id uuid;
  v_phone text;
BEGIN
  IF p_token IS NULL THEN
    RAISE EXCEPTION 'Missing verification token';
  END IF;

  SELECT * INTO v_tok
  FROM public.driver_signup_tokens
  WHERE token = p_token
  FOR UPDATE;

  IF v_tok.token IS NULL THEN
    RAISE EXCEPTION 'Invalid driver verification token';
  END IF;

  IF v_tok.used_at IS NOT NULL THEN
    RAISE EXCEPTION 'Driver verification token already used';
  END IF;

  IF v_tok.expires_at < now() THEN
    RAISE EXCEPTION 'Driver verification token expired';
  END IF;

  IF auth.uid() IS NOT NULL THEN
    v_target_uid := auth.uid();
  ELSIF p_user_id IS NOT NULL THEN
    v_target_uid := p_user_id;
  ELSE
    RAISE EXCEPTION 'Authenticated user required';
  END IF;

  SELECT lower(email), created_at
  INTO v_user_email, v_user_created
  FROM auth.users
  WHERE id = v_target_uid;

  IF v_user_email IS NULL OR v_user_email <> lower(v_tok.email) THEN
    RAISE EXCEPTION 'Token email mismatch';
  END IF;

  IF auth.uid() IS NULL AND v_user_created < now() - interval '10 minutes' THEN
    RAISE EXCEPTION 'Verification window expired; sign in and contact admin';
  END IF;

  v_phone := coalesce(nullif(trim(coalesce(p_phone, '')), ''), v_tok.phone);

  -- Re-check bus & owner inside transaction
  SELECT b.*
  INTO v_existing_bus
  FROM public.buses b
  WHERE b.reg_no_normalized = v_tok.bus_reg_normalized
  ORDER BY b.id ASC
  LIMIT 1
  FOR UPDATE;

  IF v_existing_bus.id IS NOT NULL THEN
    SELECT d.profile_id INTO v_owner_profile
    FROM public.drivers d
    WHERE d.bus_id = v_existing_bus.id
    LIMIT 1;

    IF v_owner_profile IS NOT NULL AND v_owner_profile <> v_target_uid THEN
      RAISE EXCEPTION 'Bus registration number is already assigned to another driver';
    END IF;

    UPDATE public.buses
    SET reg_no = v_tok.bus_reg_normalized,
        reg_no_normalized = v_tok.bus_reg_normalized,
        route_id = coalesce(v_tok.route_id, route_id),
        active = true
    WHERE id = v_existing_bus.id
    RETURNING id INTO v_bus_id;
  ELSE
    INSERT INTO public.buses (reg_no, reg_no_normalized, route_id, active)
    VALUES (v_tok.bus_reg_normalized, v_tok.bus_reg_normalized, v_tok.route_id, true)
    RETURNING id INTO v_bus_id;
  END IF;

  -- Ensure profile exists and promote to driver
  INSERT INTO public.profiles (id, full_name, phone, role)
  VALUES (
    v_target_uid,
    coalesce(nullif(trim(coalesce(p_full_name, '')), ''), v_tok.full_name, 'Driver'),
    v_phone,
    'driver'
  )
  ON CONFLICT (id) DO UPDATE
  SET role = 'driver',
      full_name = coalesce(nullif(trim(coalesce(p_full_name, '')), ''), v_tok.full_name, public.profiles.full_name),
      phone = coalesce(v_phone, public.profiles.phone);

  -- Upsert drivers record with linked bus_id & phone
  INSERT INTO public.drivers (profile_id, bus_id, phone)
  VALUES (v_target_uid, v_bus_id, v_phone)
  ON CONFLICT (profile_id) DO UPDATE
  SET bus_id = v_bus_id,
      phone = coalesce(v_phone, public.drivers.phone);

  UPDATE public.driver_signup_tokens
  SET used_at = now()
  WHERE token = p_token;

  INSERT INTO public.audit_logs (actor_id, action, entity, entity_id)
  VALUES (
    v_target_uid,
    'COMPLETE_DRIVER_SIGNUP',
    'buses',
    v_bus_id::text
  );

  RETURN jsonb_build_object('ok', true, 'bus_id', v_bus_id, 'reg_no', v_tok.bus_reg_normalized);
END;
$$;

GRANT EXECUTE ON FUNCTION public.complete_driver_signup(uuid, text, text, uuid) TO anon, authenticated;

-- Step C: Rollback RPC if client completion fails immediately after auth.signUp()
CREATE OR REPLACE FUNCTION public.rollback_unverified_driver_signup(
  p_token uuid,
  p_user_id uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_tok public.driver_signup_tokens%ROWTYPE;
  v_target_uid uuid;
  v_user_email text;
  v_user_created timestamptz;
  v_role text;
  v_trip_count integer := 0;
BEGIN
  SELECT * INTO v_tok FROM public.driver_signup_tokens WHERE token = p_token;
  IF v_tok.token IS NULL OR v_tok.used_at IS NOT NULL THEN
    RETURN false;
  END IF;

  v_target_uid := coalesce(auth.uid(), p_user_id);
  IF v_target_uid IS NULL THEN
    RETURN false;
  END IF;

  SELECT lower(u.email), u.created_at, p.role
  INTO v_user_email, v_user_created, v_role
  FROM auth.users u
  LEFT JOIN public.profiles p ON p.id = u.id
  WHERE u.id = v_target_uid;

  IF v_user_email IS NULL OR v_user_email <> lower(v_tok.email) THEN
    RETURN false;
  END IF;

  IF v_user_created < now() - interval '5 minutes' OR coalesce(v_role, 'passenger') <> 'passenger' THEN
    RETURN false;
  END IF;

  SELECT count(*)
  INTO v_trip_count
  FROM public.trips t
  JOIN public.drivers d ON d.id = t.driver_id
  WHERE d.profile_id = v_target_uid;

  IF v_trip_count > 0 THEN
    RETURN false;
  END IF;

  DELETE FROM auth.users WHERE id = v_target_uid;
  DELETE FROM public.driver_signup_tokens WHERE token = p_token;
  RETURN true;
END;
$$;

GRANT EXECUTE ON FUNCTION public.rollback_unverified_driver_signup(uuid, uuid) TO anon, authenticated;

-- 5. Orphaned Driver Sign-Up Audit View (Read-only Review, Never Auto-Delete)
CREATE OR REPLACE VIEW public.admin_orphaned_driver_signups AS
SELECT
  u.id AS user_id,
  u.email,
  u.created_at,
  p.full_name,
  p.phone,
  p.role,
  u.raw_user_meta_data ->> 'signup_intent' AS signup_intent
FROM auth.users u
JOIN public.profiles p ON p.id = u.id
WHERE p.role = 'passenger'
  AND coalesce(u.raw_user_meta_data ->> 'signup_intent', '') = 'driver'
  AND NOT EXISTS (
    SELECT 1
    FROM public.trips t
    JOIN public.drivers d ON d.id = t.driver_id
    WHERE d.profile_id = u.id
  )
  AND NOT EXISTS (SELECT 1 FROM public.saved_trips s WHERE s.user_id = u.id)
  AND NOT EXISTS (SELECT 1 FROM public.complaints c WHERE c.user_id = u.id);
