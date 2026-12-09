-- ============================================================================
-- Migration 004: Server-Only App Secrets + Shared Progressive Key Lockouts
-- ============================================================================
-- Idempotent migration. Run in Supabase SQL Editor AFTER 001, 002, and 003.
-- Features:
--   1. public.app_secret_hashes: bcrypt-hashed server secrets (RLS enabled, no public access)
--   2. public.key_attempt_locks: shared 3-attempt escalating lockouts (admin + driver)
--      Lock schedule on every 3rd wrong attempt:
--        Strike 1 -> 1 min | Strike 2 -> 5 min | Strike 3 -> 15 min
--        Strike 4 -> 1 hr  | Strike 5+ -> 24 hrs
--      Success resets strike_level and failed_count to 0.
--   3. Server RPCs:
--      - get_key_lock_status(kind, email, device_id)
--      - verify_admin_secret_key(email, secret_key, device_id)
--      - verify_driver_signup_prereqs(..., p_device_id) [updated for shared lockouts]
--      - admin_list_key_locks() / admin_clear_key_lock(identifier, kind)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Server-Only App Secrets Table ------------------------------------------
CREATE TABLE IF NOT EXISTS public.app_secret_hashes (
  name text PRIMARY KEY,
  secret_hash text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.app_secret_hashes ENABLE ROW LEVEL SECURITY;

-- 2. Shared Key Attempt Locks Table -----------------------------------------
CREATE TABLE IF NOT EXISTS public.key_attempt_locks (
  identifier text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('admin', 'driver')),
  failed_count integer NOT NULL DEFAULT 0,
  strike_level integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  last_attempt timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (identifier, kind)
);

CREATE INDEX IF NOT EXISTS idx_key_attempt_locks_kind_until
  ON public.key_attempt_locks (kind, locked_until DESC);

ALTER TABLE public.key_attempt_locks ENABLE ROW LEVEL SECURITY;

-- Helper: build list of server-enforced identifiers (uid, normalized email, hashed device id)
CREATE OR REPLACE FUNCTION public._key_lock_identifiers(
  p_user_id uuid DEFAULT NULL,
  p_email text DEFAULT NULL,
  p_device_id text DEFAULT NULL
)
RETURNS text[]
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
  v_ids text[] := '{}';
  v_email text := lower(trim(coalesce(p_email, '')));
  v_dev text := trim(coalesce(p_device_id, ''));
BEGIN
  IF p_user_id IS NOT NULL THEN
    v_ids := array_append(v_ids, 'uid:' || p_user_id::text);
  END IF;
  IF length(v_email) > 0 THEN
    v_ids := array_append(v_ids, 'email:' || v_email);
  END IF;
  IF length(v_dev) > 0 THEN
    v_ids := array_append(v_ids, 'dev:' || encode(digest(v_dev, 'sha256'), 'hex'));
  END IF;
  IF array_length(v_ids, 1) IS NULL THEN
    v_ids := ARRAY['anon:global'];
  END IF;
  RETURN v_ids;
END;
$$;

-- Helper: escalating lock duration by strike level (1m, 5m, 15m, 1h, 24h)
CREATE OR REPLACE FUNCTION public._lock_duration_for_strike(p_strike integer)
RETURNS interval
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN coalesce(p_strike, 1) <= 1 THEN interval '1 minute'
    WHEN p_strike = 2 THEN interval '5 minutes'
    WHEN p_strike = 3 THEN interval '15 minutes'
    WHEN p_strike = 4 THEN interval '1 hour'
    ELSE interval '24 hours'
  END;
$$;

-- Internal Helper: check active lock across any matching identifier
CREATE OR REPLACE FUNCTION public._read_key_lock(
  p_ids text[],
  p_kind text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
  v_now timestamptz := now();
  v_row public.key_attempt_locks%ROWTYPE;
  v_rem integer := 0;
BEGIN
  SELECT *
  INTO v_row
  FROM public.key_attempt_locks
  WHERE kind = p_kind
    AND identifier = ANY(p_ids)
    AND locked_until IS NOT NULL
    AND locked_until > v_now
  ORDER BY locked_until DESC, strike_level DESC
  LIMIT 1;

  IF v_row.identifier IS NOT NULL THEN
    v_rem := greatest(1, ceil(extract(epoch FROM (v_row.locked_until - v_now)))::integer);
    RETURN jsonb_build_object(
      'locked', true,
      'remaining_seconds', v_rem,
      'locked_until', v_row.locked_until,
      'strike_level', v_row.strike_level,
      'failed_count', 3,
      'remaining_attempts', 0
    );
  END IF;

  -- Not currently locked -> read current failed_count / strike_level in this cycle
  SELECT *
  INTO v_row
  FROM public.key_attempt_locks
  WHERE kind = p_kind
    AND identifier = ANY(p_ids)
  ORDER BY strike_level DESC, failed_count DESC, last_attempt DESC
  LIMIT 1;

  IF v_row.identifier IS NULL THEN
    RETURN jsonb_build_object(
      'locked', false,
      'remaining_seconds', 0,
      'locked_until', NULL,
      'strike_level', 0,
      'failed_count', 0,
      'remaining_attempts', 3
    );
  END IF;

  -- If an old lock has already expired, next cycle has 3 fresh attempts while strike_level persists
  IF v_row.locked_until IS NOT NULL AND v_row.locked_until <= v_now THEN
    RETURN jsonb_build_object(
      'locked', false,
      'remaining_seconds', 0,
      'locked_until', NULL,
      'strike_level', v_row.strike_level,
      'failed_count', 0,
      'remaining_attempts', 3
    );
  END IF;

  RETURN jsonb_build_object(
    'locked', false,
    'remaining_seconds', 0,
    'locked_until', NULL,
    'strike_level', v_row.strike_level,
    'failed_count', v_row.failed_count,
    'remaining_attempts', greatest(0, 3 - v_row.failed_count)
  );
END;
$$;

-- Internal Helper: record a failed key attempt & escalate lock on 3rd failure
CREATE OR REPLACE FUNCTION public._record_key_failure(
  p_ids text[],
  p_kind text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
  v_now timestamptz := now();
  v_id text;
  v_cur_failed integer := 0;
  v_cur_strike integer := 0;
  v_cur_until timestamptz;
  v_new_failed integer;
  v_new_strike integer;
  v_new_until timestamptz := NULL;
  v_max_failed integer := 0;
  v_max_strike integer := 0;
  v_max_until timestamptz := NULL;
  v_rem integer := 0;
BEGIN
  -- Compute shared baseline across caller's matching identifiers so clearing storage cannot reset count
  SELECT
    coalesce(max(CASE WHEN locked_until IS NOT NULL AND locked_until <= v_now THEN 0 ELSE failed_count END), 0),
    coalesce(max(strike_level), 0)
  INTO v_cur_failed, v_cur_strike
  FROM public.key_attempt_locks
  WHERE kind = p_kind
    AND identifier = ANY(p_ids);

  v_new_failed := v_cur_failed + 1;

  IF v_new_failed >= 3 THEN
    v_new_strike := v_cur_strike + 1;
    v_new_failed := 0;
    v_new_until := v_now + public._lock_duration_for_strike(v_new_strike);
  ELSE
    v_new_strike := v_cur_strike;
    v_new_until := NULL;
  END IF;

  FOREACH v_id IN ARRAY p_ids LOOP
    INSERT INTO public.key_attempt_locks (
      identifier, kind, failed_count, strike_level, locked_until, last_attempt
    )
    VALUES (
      v_id, p_kind, v_new_failed, v_new_strike, v_new_until, v_now
    )
    ON CONFLICT (identifier, kind) DO UPDATE
    SET failed_count = EXCLUDED.failed_count,
        strike_level = EXCLUDED.strike_level,
        locked_until = EXCLUDED.locked_until,
        last_attempt = EXCLUDED.last_attempt;
  END LOOP;

  IF v_new_until IS NOT NULL THEN
    v_rem := greatest(1, ceil(extract(epoch FROM (v_new_until - v_now)))::integer);
    RETURN jsonb_build_object(
      'locked', true,
      'remaining_seconds', v_rem,
      'locked_until', v_new_until,
      'strike_level', v_new_strike,
      'failed_count', 3,
      'remaining_attempts', 0
    );
  END IF;

  RETURN jsonb_build_object(
    'locked', false,
    'remaining_seconds', 0,
    'locked_until', NULL,
    'strike_level', v_new_strike,
    'failed_count', v_new_failed,
    'remaining_attempts', greatest(0, 3 - v_new_failed)
  );
END;
$$;

-- Internal Helper: reset attempts and strikes on valid key
CREATE OR REPLACE FUNCTION public._reset_key_locks(
  p_ids text[],
  p_kind text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
BEGIN
  DELETE FROM public.key_attempt_locks
  WHERE kind = p_kind
    AND identifier = ANY(p_ids);
END;
$$;

-- 3. Public RPC: Query Current Lock Status (on mount / page refresh) -------
CREATE OR REPLACE FUNCTION public.get_key_lock_status(
  p_kind text,
  p_email text DEFAULT NULL,
  p_device_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
  v_ids text[];
BEGIN
  IF p_kind NOT IN ('admin', 'driver') THEN
    RETURN jsonb_build_object('locked', false, 'remaining_seconds', 0, 'remaining_attempts', 3, 'strike_level', 0);
  END IF;

  v_ids := public._key_lock_identifiers(auth.uid(), p_email, p_device_id);
  RETURN public._read_key_lock(v_ids, p_kind);
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_key_lock_status(text, text, text) TO anon, authenticated;

-- 4. Public RPC: Verify Admin Secret Key Against Hash + Enforce Lockout -----
CREATE OR REPLACE FUNCTION public.verify_admin_secret_key(
  p_email text,
  p_secret_key text,
  p_device_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
  v_ids text[] := public._key_lock_identifiers(auth.uid(), p_email, p_device_id);
  v_lock jsonb;
  v_hash text;
  v_fail jsonb;
BEGIN
  -- 1. Enforce active lock BEFORE comparing secret key
  v_lock := public._read_key_lock(v_ids, 'admin');
  IF coalesce((v_lock->>'locked')::boolean, false) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'locked',
      'error', 'Too many wrong attempts. Please wait until the timer ends.'
    ) || v_lock;
  END IF;

  -- 2. Fetch server-side bcrypt hash
  SELECT secret_hash INTO v_hash
  FROM public.app_secret_hashes
  WHERE name = 'admin_secret_key'
  LIMIT 1;

  IF v_hash IS NULL OR length(trim(v_hash)) = 0 THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'not_configured',
      'error', 'Admin secret key is not configured on the server.'
    );
  END IF;

  -- 3. Constant-time pgcrypto crypt comparison
  IF crypt(trim(coalesce(p_secret_key, '')), v_hash) = v_hash THEN
    PERFORM public._reset_key_locks(v_ids, 'admin');
    RETURN jsonb_build_object(
      'ok', true,
      'locked', false,
      'remaining_seconds', 0,
      'strike_level', 0,
      'remaining_attempts', 3
    );
  END IF;

  -- 4. Wrong key -> increment failed count & escalate lock on 3rd failure
  v_fail := public._record_key_failure(v_ids, 'admin');
  RETURN jsonb_build_object(
    'ok', false,
    'code', CASE WHEN coalesce((v_fail->>'locked')::boolean, false) THEN 'locked' ELSE 'invalid_admin_key' END,
    'error', CASE WHEN coalesce((v_fail->>'locked')::boolean, false) THEN 'Too many wrong attempts.' ELSE 'Wrong admin secret key.' END
  ) || v_fail;
END;
$$;

GRANT EXECUTE ON FUNCTION public.verify_admin_secret_key(text, text, text) TO anon, authenticated;

-- 5. Update verify_driver_signup_prereqs to use shared 3-attempt escalating locks
DROP FUNCTION IF EXISTS public.verify_driver_signup_prereqs(text, text, text, uuid, text, text);
CREATE OR REPLACE FUNCTION public.verify_driver_signup_prereqs(
  p_email text,
  p_driver_key text,
  p_bus_reg_no text,
  p_route_id uuid DEFAULT NULL,
  p_full_name text DEFAULT NULL,
  p_phone text DEFAULT NULL,
  p_device_id text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, extensions
AS $$
DECLARE
  v_email_key text := lower(trim(coalesce(p_email, '')));
  v_norm_bus text := public.normalize_bus_reg(p_bus_reg_no);
  v_ids text[];
  v_lock jsonb;
  v_fail jsonb;
  v_active_key text;
  v_taken_driver_id uuid;
  v_token uuid;
  v_now timestamptz := now();
BEGIN
  IF length(v_email_key) < 3 OR position('@' IN v_email_key) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'invalid_email', 'error', 'Enter a valid email address.');
  END IF;

  IF length(v_norm_bus) < 6 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'invalid_bus_reg', 'error', 'Enter a valid bus registration number.');
  END IF;

  v_ids := public._key_lock_identifiers(auth.uid(), v_email_key, p_device_id);

  -- 1. Enforce active lock BEFORE even checking driver key
  v_lock := public._read_key_lock(v_ids, 'driver');
  IF coalesce((v_lock->>'locked')::boolean, false) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'locked',
      'error', 'Too many wrong key attempts. Wait until the timer finishes.'
    ) || v_lock;
  END IF;

  -- 2. Verify driver key against driver_signup_config
  SELECT driver_key INTO v_active_key
  FROM public.driver_signup_config
  WHERE is_active = true
  ORDER BY created_at DESC
  LIMIT 1;

  IF v_active_key IS NULL OR length(trim(v_active_key)) = 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'not_configured', 'error', 'Driver key is not configured.');
  END IF;

  IF trim(coalesce(p_driver_key, '')) <> trim(v_active_key) THEN
    v_fail := public._record_key_failure(v_ids, 'driver');
    RETURN jsonb_build_object(
      'ok', false,
      'code', CASE WHEN coalesce((v_fail->>'locked')::boolean, false) THEN 'locked' ELSE 'invalid_driver_key' END,
      'error', CASE WHEN coalesce((v_fail->>'locked')::boolean, false) THEN 'Too many wrong attempts.' ELSE 'Invalid driver secret key.' END
    ) || v_fail;
  END IF;

  -- 3. Valid driver key -> reset lock strikes
  PERFORM public._reset_key_locks(v_ids, 'driver');

  -- 4. Ensure normalized bus is not already assigned to another driver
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

  -- 5. Mint single-use driver verification token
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

GRANT EXECUTE ON FUNCTION public.verify_driver_signup_prereqs(text, text, text, uuid, text, text, text) TO anon, authenticated;

-- 6. Admin Lock Inspection & Manual Unlock RPCs ------------------------------
CREATE OR REPLACE FUNCTION public.admin_list_key_locks()
RETURNS TABLE (
  identifier text,
  kind text,
  failed_count integer,
  strike_level integer,
  locked_until timestamptz,
  last_attempt timestamptz,
  is_locked boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'Forbidden: admin access required';
  END IF;

  RETURN QUERY
  SELECT
    k.identifier,
    k.kind,
    k.failed_count,
    k.strike_level,
    k.locked_until,
    k.last_attempt,
    (k.locked_until IS NOT NULL AND k.locked_until > now()) AS is_locked
  FROM public.key_attempt_locks k
  ORDER BY (k.locked_until IS NOT NULL AND k.locked_until > now()) DESC,
           k.locked_until DESC NULLS LAST,
           k.last_attempt DESC;
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_list_key_locks() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_clear_key_lock(
  p_identifier text,
  p_kind text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'Forbidden: admin access required';
  END IF;

  DELETE FROM public.key_attempt_locks
  WHERE identifier = p_identifier
    AND kind = p_kind;

  INSERT INTO public.audit_logs (actor_id, action, entity, entity_id)
  VALUES (auth.uid(), 'CLEAR_KEY_LOCK_' || upper(p_kind), 'key_attempt_locks', p_identifier);

  RETURN true;
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_clear_key_lock(text, text) TO authenticated;
