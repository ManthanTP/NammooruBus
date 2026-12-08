-- ============================================================================
-- Migration 003: Normalized Unique Bus Registration + Atomic Driver Sign-Up
-- ============================================================================
-- Idempotent migration. Run in Supabase SQL Editor AFTER 001 and 002.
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
  reg_no_normalized,
  count(*) AS duplicate_count,
  jsonb_agg(
    jsonb_build_object(
      'id', b.id,
      'reg_no', b.reg_no,
      'driver_id', b.driver_id,
      'route_id', b.route_id,
      'is_active', b.is_active,
      'created_at', b.created_at
    ) ORDER BY (b.driver_id IS NOT NULL) DESC, b.created_at ASC
  ) AS buses
FROM public.buses b
WHERE reg_no_normalized IS NOT NULL
  AND length(reg_no_normalized) > 0
GROUP BY reg_no_normalized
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

  -- Preserve driver/route on kept row if missing
  IF v_keep.driver_id IS NULL AND v_remove.driver_id IS NOT NULL THEN
    UPDATE public.buses SET driver_id = v_remove.driver_id WHERE id = p_keep_bus_id;
  END IF;
  IF v_keep.route_id IS NULL AND v_remove.route_id IS NOT NULL THEN
    UPDATE public.buses SET route_id = v_remove.route_id WHERE id = p_keep_bus_id;
  END IF;

  -- Reassign trip references to kept bus
  UPDATE public.trips
  SET bus_id = p_keep_bus_id
  WHERE bus_id = p_remove_bus_id;

  -- Clear driver reference and delete duplicate
  DELETE FROM public.buses WHERE id = p_remove_bus_id;

  -- Try enforcing unique index if no duplicates remain
  SELECT count(*) INTO v_dup_left FROM public.admin_duplicate_buses;
  IF v_dup_left = 0 THEN
    EXECUTE 'CREATE UNIQUE INDEX IF NOT EXISTS idx_buses_reg_no_normalized_unique ON public.buses (reg_no_normalized) WHERE reg_no_normalized IS NOT NULL AND length(reg_no_normalized) > 0';
  END IF;

  INSERT INTO public.audit_logs (actor_id, action, target_table, target_id, details)
  VALUES (
    auth.uid(),
    'admin_merge_duplicate_buses',
    'buses',
    p_keep_bus_id,
    jsonb_build_object(
      'kept_bus_id', p_keep_bus_id,
      'removed_bus_id', p_remove_bus_id,
      'reg_no_normalized', v_keep.reg_no_normalized
    )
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
    b.driver_id,
    b.route_id,
    r.code AS route_code,
    r.name_en AS route_name_en,
    p.full_name AS driver_name
  INTO v_bus
  FROM public.buses b
  LEFT JOIN public.routes r ON r.id = b.route_id
  LEFT JOIN public.profiles p ON p.id = b.driver_id
  WHERE b.reg_no_normalized = v_norm
  ORDER BY (b.driver_id IS NOT NULL) DESC, b.created_at ASC
  LIMIT 1;

  IF v_bus.id IS NULL THEN
    RETURN jsonb_build_object(
      'status', 'free',
      'normalized', v_norm,
      'bus', NULL,
      'masked_driver', NULL
    );
  END IF;

  IF v_bus.driver_id IS NULL OR (p_exclude_driver_id IS NOT NULL AND v_bus.driver_id = p_exclude_driver_id) THEN
    RETURN jsonb_build_object(
      'status', CASE WHEN v_bus.driver_id IS NULL THEN 'unassigned' ELSE 'owned_by_self' END,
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

-- 3. Atomic Driver Sign-Up Precheck, Completion & Rollback -------------------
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
  v_taken_bus record;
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

  -- Ensure normalized bus is not already owned by another driver
  SELECT id, driver_id
  INTO v_taken_bus
  FROM public.buses
  WHERE reg_no_normalized = v_norm_bus
    AND driver_id IS NOT NULL
  LIMIT 1;

  IF v_taken_bus.id IS NOT NULL THEN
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
  v_bus_id uuid;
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

  -- Determine user id safely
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

  -- When email confirmation left auth.uid() null, only allow brand-new signup within 10 minutes
  IF auth.uid() IS NULL AND v_user_created < now() - interval '10 minutes' THEN
    RAISE EXCEPTION 'Verification window expired; sign in and contact admin';
  END IF;

  -- Re-check bus availability inside transaction
  SELECT * INTO v_existing_bus
  FROM public.buses
  WHERE reg_no_normalized = v_tok.bus_reg_normalized
  ORDER BY (driver_id IS NOT NULL) DESC, created_at ASC
  LIMIT 1
  FOR UPDATE;

  IF v_existing_bus.id IS NOT NULL AND v_existing_bus.driver_id IS NOT NULL AND v_existing_bus.driver_id <> v_target_uid THEN
    RAISE EXCEPTION 'Bus registration number is already assigned to another driver';
  END IF;

  -- Ensure profile exists and promote to driver
  INSERT INTO public.profiles (id, full_name, phone, role, updated_at)
  VALUES (
    v_target_uid,
    coalesce(nullif(trim(coalesce(p_full_name, '')), ''), v_tok.full_name, 'Driver'),
    coalesce(nullif(trim(coalesce(p_phone, '')), ''), v_tok.phone),
    'driver',
    now()
  )
  ON CONFLICT (id) DO UPDATE
  SET role = 'driver',
      full_name = coalesce(nullif(trim(coalesce(p_full_name, '')), ''), v_tok.full_name, public.profiles.full_name),
      phone = coalesce(nullif(trim(coalesce(p_phone, '')), ''), v_tok.phone, public.profiles.phone),
      updated_at = now();

  -- Maintain legacy drivers table if present
  IF to_regclass('public.drivers') IS NOT NULL THEN
    INSERT INTO public.drivers (profile_id)
    VALUES (v_target_uid)
    ON CONFLICT (profile_id) DO NOTHING;
  END IF;

  -- Claim existing unassigned bus OR insert normalized bus
  IF v_existing_bus.id IS NOT NULL THEN
    UPDATE public.buses
    SET driver_id = v_target_uid,
        reg_no = v_tok.bus_reg_normalized,
        reg_no_normalized = v_tok.bus_reg_normalized,
        route_id = coalesce(v_tok.route_id, route_id),
        is_active = true
    WHERE id = v_existing_bus.id
    RETURNING id INTO v_bus_id;
  ELSE
    INSERT INTO public.buses (reg_no, reg_no_normalized, driver_id, route_id, is_active)
    VALUES (v_tok.bus_reg_normalized, v_tok.bus_reg_normalized, v_target_uid, v_tok.route_id, true)
    RETURNING id INTO v_bus_id;
  END IF;

  UPDATE public.driver_signup_tokens
  SET used_at = now()
  WHERE token = p_token;

  INSERT INTO public.audit_logs (actor_id, action, target_table, target_id, details)
  VALUES (
    v_target_uid,
    'complete_driver_signup',
    'buses',
    v_bus_id,
    jsonb_build_object('reg_no_normalized', v_tok.bus_reg_normalized, 'route_id', v_tok.route_id)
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

  SELECT count(*) INTO v_trip_count FROM public.trips WHERE driver_id = v_target_uid;
  IF v_trip_count > 0 THEN
    RETURN false;
  END IF;

  DELETE FROM auth.users WHERE id = v_target_uid;
  DELETE FROM public.driver_signup_tokens WHERE token = p_token;
  RETURN true;
END;
$$;

GRANT EXECUTE ON FUNCTION public.rollback_unverified_driver_signup(uuid, uuid) TO anon, authenticated;

-- 4. Orphaned Driver Sign-Up Audit View (Read-only Review, Never Auto-Delete)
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
  AND NOT EXISTS (SELECT 1 FROM public.trips t WHERE t.driver_id = u.id)
  AND NOT EXISTS (SELECT 1 FROM public.saved_trips s WHERE s.user_id = u.id)
  AND NOT EXISTS (SELECT 1 FROM public.complaints c WHERE c.user_id = u.id);
