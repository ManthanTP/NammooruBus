-- ============================================================================
-- MIGRATION 006: Off-Route Events, Driver Diversion Status & Direction Turn-around
-- Idempotent: safe to re-run in Supabase SQL Editor.
-- Run order: 6th (after 005_route_road_paths.sql).
-- ============================================================================

-- 1. Extend public.trips with diversion note and live off-route flags
ALTER TABLE public.trips
  ADD COLUMN IF NOT EXISTS diversion_note text,
  ADD COLUMN IF NOT EXISTS is_off_route boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS off_route_since timestamptz;

-- Replace status CHECK constraint cleanly to include 'diversion'
DO $$
DECLARE
  v_con text;
BEGIN
  FOR v_con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.trips'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.trips DROP CONSTRAINT %I', v_con);
  END LOOP;

  ALTER TABLE public.trips
    ADD CONSTRAINT trips_status_check
    CHECK (status IN ('active','delayed','breakdown','diversion','ended'));
END $$;

-- 2. Extend public.trip_events with ended_at & max_distance_m and new event types
ALTER TABLE public.trip_events
  ADD COLUMN IF NOT EXISTS ended_at timestamptz,
  ADD COLUMN IF NOT EXISTS max_distance_m int;

DO $$
DECLARE
  v_con text;
BEGIN
  FOR v_con IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.trip_events'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%event_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.trip_events DROP CONSTRAINT %I', v_con);
  END LOOP;

  ALTER TABLE public.trip_events
    ADD CONSTRAINT trip_events_event_type_check
    CHECK (event_type IN ('delayed','breakdown','resumed','crowd','diversion','off_route'));
END $$;

-- Allow drivers to update their own trip_events (e.g. closing an open off_route event with ended_at & max_distance_m)
DROP POLICY IF EXISTS "trip_events driver update own" ON public.trip_events;
CREATE POLICY "trip_events driver update own" ON public.trip_events
  FOR UPDATE
  USING (
    EXISTS (
      SELECT 1 FROM public.trips t
      JOIN public.drivers d ON d.id = t.driver_id
      WHERE t.id = trip_id AND d.profile_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.trips t
      JOIN public.drivers d ON d.id = t.driver_id
      WHERE t.id = trip_id AND d.profile_id = auth.uid()
    )
  );

-- 3. Update driver_record_trip_event RPC to handle 'diversion' and 'off_route'
CREATE OR REPLACE FUNCTION public.driver_record_trip_event(
  p_trip uuid,
  p_event_type text,
  p_reason text DEFAULT NULL,
  p_delay_minutes int DEFAULT NULL,
  p_note text DEFAULT NULL,
  p_crowd_level text DEFAULT NULL,
  p_max_distance_m int DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_event_id uuid;
  v_current_peak text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'login_required'; END IF;
  IF p_event_type NOT IN ('delayed','breakdown','resumed','crowd','diversion','off_route') THEN
    RAISE EXCEPTION 'invalid_event_type';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.trips t
    JOIN public.drivers d ON d.id = t.driver_id
    WHERE t.id = p_trip AND d.profile_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  INSERT INTO public.trip_events(
    trip_id, event_type, reason, delay_minutes, note, crowd_level, max_distance_m, actor_id
  )
  VALUES (
    p_trip,
    p_event_type,
    nullif(trim(coalesce(p_reason, '')), ''),
    p_delay_minutes,
    nullif(trim(coalesce(p_note, '')), ''),
    p_crowd_level,
    p_max_distance_m,
    auth.uid()
  )
  RETURNING id INTO v_event_id;

  IF p_event_type = 'delayed' THEN
    UPDATE public.trips
    SET status = 'delayed',
        delay_reason = nullif(trim(coalesce(p_reason, '')), ''),
        delay_minutes = p_delay_minutes
    WHERE id = p_trip;
  ELSIF p_event_type = 'breakdown' THEN
    UPDATE public.trips
    SET status = 'breakdown',
        breakdown_note = nullif(trim(coalesce(p_note, '')), '')
    WHERE id = p_trip;
  ELSIF p_event_type = 'diversion' THEN
    UPDATE public.trips
    SET status = 'diversion',
        diversion_note = nullif(trim(coalesce(p_note, '')), '')
    WHERE id = p_trip;
  ELSIF p_event_type = 'off_route' THEN
    UPDATE public.trips
    SET is_off_route = true,
        off_route_since = coalesce(off_route_since, now())
    WHERE id = p_trip;
  ELSIF p_event_type = 'resumed' THEN
    UPDATE public.trips
    SET status = 'active',
        delay_reason = NULL,
        delay_minutes = NULL,
        breakdown_note = NULL,
        diversion_note = NULL,
        is_off_route = false,
        off_route_since = NULL
    WHERE id = p_trip;
  ELSIF p_event_type = 'crowd' AND p_crowd_level IN ('empty','moderate','full') THEN
    SELECT peak_crowd INTO v_current_peak FROM public.trips WHERE id = p_trip;
    UPDATE public.trips
    SET crowd_level = p_crowd_level,
        driver_crowd_level = p_crowd_level,
        driver_crowd_updated_at = now(),
        peak_crowd = CASE
          WHEN public.crowd_severity(p_crowd_level) > public.crowd_severity(v_current_peak) THEN p_crowd_level
          ELSE v_current_peak
        END
    WHERE id = p_trip;
  END IF;

  RETURN v_event_id;
END $$;

GRANT EXECUTE ON FUNCTION public.driver_record_trip_event(uuid, text, text, int, text, text, int) TO authenticated;

-- 4. Close an open off_route event when bus rejoins the route or trip ends
CREATE OR REPLACE FUNCTION public.driver_close_off_route_event(
  p_trip uuid,
  p_event_id uuid DEFAULT NULL,
  p_max_distance_m int DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'login_required'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.trips t
    JOIN public.drivers d ON d.id = t.driver_id
    WHERE t.id = p_trip AND d.profile_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  IF p_event_id IS NOT NULL THEN
    UPDATE public.trip_events
    SET ended_at = coalesce(ended_at, now()),
        max_distance_m = GREATEST(coalesce(max_distance_m, 0), coalesce(p_max_distance_m, 0))
    WHERE id = p_event_id AND trip_id = p_trip AND event_type = 'off_route';
  ELSE
    UPDATE public.trip_events
    SET ended_at = coalesce(ended_at, now()),
        max_distance_m = GREATEST(coalesce(max_distance_m, 0), coalesce(p_max_distance_m, 0))
    WHERE trip_id = p_trip AND event_type = 'off_route' AND ended_at IS NULL;
  END IF;

  UPDATE public.trips
  SET is_off_route = false,
      off_route_since = NULL
  WHERE id = p_trip;
END $$;

GRANT EXECUTE ON FUNCTION public.driver_close_off_route_event(uuid, uuid, int) TO authenticated;

-- 5. Switch active trip direction cleanly at terminus turnaround
CREATE OR REPLACE FUNCTION public.driver_switch_direction(
  p_trip uuid,
  p_direction smallint
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'login_required'; END IF;
  IF p_direction NOT IN (0, 1) THEN RAISE EXCEPTION 'invalid_direction'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.trips t
    JOIN public.drivers d ON d.id = t.driver_id
    WHERE t.id = p_trip AND d.profile_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  UPDATE public.trips
  SET direction = p_direction
  WHERE id = p_trip;
END $$;

GRANT EXECUTE ON FUNCTION public.driver_switch_direction(uuid, smallint) TO authenticated;
