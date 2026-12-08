-- ============================================================================
-- MIGRATION 001: Trip Events (Delays, Breakdowns, Resumed, Crowd) & Unified Crowd Rule
-- Idempotent: safe to re-run in Supabase SQL Editor.
-- Run order: 1st (after base schema.sql / driver_signup.sql / driver_bus.sql / route_geometry.sql).
-- ============================================================================

-- 1. Extend public.trips with status details, driver crowd tracking, peak crowd, and distance
ALTER TABLE public.trips
  ADD COLUMN IF NOT EXISTS delay_reason text,
  ADD COLUMN IF NOT EXISTS delay_minutes int,
  ADD COLUMN IF NOT EXISTS breakdown_note text,
  ADD COLUMN IF NOT EXISTS driver_crowd_level text CHECK (driver_crowd_level IN ('empty','moderate','full')),
  ADD COLUMN IF NOT EXISTS driver_crowd_updated_at timestamptz,
  ADD COLUMN IF NOT EXISTS peak_crowd text CHECK (peak_crowd IN ('empty','moderate','full')),
  ADD COLUMN IF NOT EXISTS distance_km numeric(7,2) DEFAULT 0;

-- 2. Create public.trip_events for timestamped delay, breakdown, resumed, and crowd events
CREATE TABLE IF NOT EXISTS public.trip_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (event_type IN ('delayed','breakdown','resumed','crowd')),
  reason text,
  delay_minutes int,
  note text,
  crowd_level text CHECK (crowd_level IN ('empty','moderate','full')),
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS trip_events_trip_created_idx
  ON public.trip_events(trip_id, created_at);

ALTER TABLE public.trip_events ENABLE ROW LEVEL SECURITY;

-- Policies on trip_events (idempotent drop + create)
DROP POLICY IF EXISTS "trip_events read active or own or admin" ON public.trip_events;
CREATE POLICY "trip_events read active or own or admin" ON public.trip_events
  FOR SELECT
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.trips t
      WHERE t.id = trip_id AND t.status <> 'ended'
    )
    OR EXISTS (
      SELECT 1 FROM public.trips t
      JOIN public.drivers d ON d.id = t.driver_id
      WHERE t.id = trip_id AND d.profile_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "trip_events driver insert own" ON public.trip_events;
CREATE POLICY "trip_events driver insert own" ON public.trip_events
  FOR INSERT
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.trips t
      JOIN public.drivers d ON d.id = t.driver_id
      WHERE t.id = trip_id AND d.profile_id = auth.uid()
    )
  );

-- Allow drivers & active passengers to read crowd_reports (needed for live 10-min majority & trip reports)
DROP POLICY IF EXISTS "crowd admin read" ON public.crowd_reports;
DROP POLICY IF EXISTS "crowd read active or own or admin" ON public.crowd_reports;
CREATE POLICY "crowd read active or own or admin" ON public.crowd_reports
  FOR SELECT
  USING (
    public.is_admin()
    OR user_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.trips t
      WHERE t.id = trip_id AND t.status <> 'ended'
    )
    OR EXISTS (
      SELECT 1 FROM public.trips t
      JOIN public.drivers d ON d.id = t.driver_id
      WHERE t.id = trip_id AND d.profile_id = auth.uid()
    )
  );

-- 3. Preserve historical crowd_level and peak_crowd when a trip ends
CREATE OR REPLACE FUNCTION public.cleanup_on_trip_end() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF new.status = 'ended' THEN
    DELETE FROM public.bus_positions WHERE trip_id = new.id;
    new.ended_at := coalesce(new.ended_at, now());
  END IF;
  RETURN new;
END $$;

-- Helper: returns numeric severity for peak crowd comparison
CREATE OR REPLACE FUNCTION public.crowd_severity(p_level text) RETURNS int
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_level
    WHEN 'full' THEN 3
    WHEN 'moderate' THEN 2
    WHEN 'empty' THEN 1
    ELSE 0
  END
$$;

-- Helper: unified crowd rule (driver level if < 10 min, else majority of passenger reports in last 10 min, else NULL)
CREATE OR REPLACE FUNCTION public.compute_effective_crowd(p_trip uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_driver_level text;
  v_driver_ts timestamptz;
  v_majority text;
BEGIN
  SELECT driver_crowd_level, driver_crowd_updated_at
  INTO v_driver_level, v_driver_ts
  FROM public.trips
  WHERE id = p_trip;

  IF v_driver_level IS NOT NULL AND v_driver_ts IS NOT NULL AND v_driver_ts > now() - interval '10 minutes' THEN
    RETURN v_driver_level;
  END IF;

  SELECT level INTO v_majority
  FROM public.crowd_reports
  WHERE trip_id = p_trip
    AND created_at > now() - interval '10 minutes'
  GROUP BY level
  ORDER BY count(*) DESC, max(created_at) DESC
  LIMIT 1;

  RETURN v_majority;
END $$;

-- 4. Update passenger report_crowd RPC to compute unified crowd & peak_crowd
CREATE OR REPLACE FUNCTION public.report_crowd(p_trip uuid, p_level text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_effective text;
  v_current_peak text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'login_required'; END IF;
  IF p_level NOT IN ('empty','moderate','full') THEN RAISE EXCEPTION 'bad_level'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.trips WHERE id = p_trip AND status <> 'ended') THEN
    RAISE EXCEPTION 'trip_not_active';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.crowd_reports
    WHERE trip_id = p_trip AND user_id = auth.uid() AND created_at > now() - interval '5 minutes'
  ) THEN
    RAISE EXCEPTION 'rate_limited';
  END IF;

  INSERT INTO public.crowd_reports(trip_id, user_id, level)
  VALUES (p_trip, auth.uid(), p_level);

  v_effective := public.compute_effective_crowd(p_trip);

  SELECT peak_crowd INTO v_current_peak FROM public.trips WHERE id = p_trip;

  UPDATE public.trips
  SET crowd_level = coalesce(v_effective, p_level),
      peak_crowd = CASE
        WHEN public.crowd_severity(p_level) > public.crowd_severity(v_current_peak) THEN p_level
        ELSE v_current_peak
      END
  WHERE id = p_trip;
END $$;

GRANT EXECUTE ON FUNCTION public.report_crowd(uuid, text) TO authenticated;

-- 5. Driver RPC to atomically update trip status/crowd and log a timestamped trip_event
CREATE OR REPLACE FUNCTION public.driver_record_trip_event(
  p_trip uuid,
  p_event_type text,
  p_reason text DEFAULT NULL,
  p_delay_minutes int DEFAULT NULL,
  p_note text DEFAULT NULL,
  p_crowd_level text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_event_id uuid;
  v_current_peak text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'login_required'; END IF;
  IF p_event_type NOT IN ('delayed','breakdown','resumed','crowd') THEN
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
    trip_id, event_type, reason, delay_minutes, note, crowd_level, actor_id
  )
  VALUES (
    p_trip,
    p_event_type,
    nullif(trim(coalesce(p_reason, '')), ''),
    p_delay_minutes,
    nullif(trim(coalesce(p_note, '')), ''),
    p_crowd_level,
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
  ELSIF p_event_type = 'resumed' THEN
    UPDATE public.trips
    SET status = 'active',
        delay_reason = NULL,
        delay_minutes = NULL,
        breakdown_note = NULL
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

GRANT EXECUTE ON FUNCTION public.driver_record_trip_event(uuid, text, text, int, text, text) TO authenticated;

-- 6. Update driver_report RPC so delays/breakdowns reflect logged trip_events even after trips end
CREATE OR REPLACE FUNCTION public.driver_report(
  p_from timestamptz DEFAULT (now() - interval '30 days'),
  p_to timestamptz DEFAULT now()
)
RETURNS TABLE (
  report_date date,
  trips_count bigint,
  total_minutes numeric,
  delayed_count bigint,
  breakdown_count bigint
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, auth
AS $$
  SELECT
    date(t.started_at) AS report_date,
    count(*)::bigint AS trips_count,
    round(
      coalesce(
        sum(extract(epoch FROM (coalesce(t.ended_at, now()) - t.started_at)) / 60.0),
        0
      )::numeric,
      1
    ) AS total_minutes,
    count(*) FILTER (
      WHERE t.status = 'delayed'
         OR EXISTS (
           SELECT 1 FROM public.trip_events e
           WHERE e.trip_id = t.id AND e.event_type = 'delayed'
         )
    )::bigint AS delayed_count,
    count(*) FILTER (
      WHERE t.status = 'breakdown'
         OR EXISTS (
           SELECT 1 FROM public.trip_events e
           WHERE e.trip_id = t.id AND e.event_type = 'breakdown'
         )
    )::bigint AS breakdown_count
  FROM public.trips t
  JOIN public.drivers d ON d.id = t.driver_id
  WHERE d.profile_id = auth.uid()
    AND t.started_at >= p_from
    AND t.started_at <= p_to
  GROUP BY date(t.started_at)
  ORDER BY report_date DESC;
$$;

GRANT EXECUTE ON FUNCTION public.driver_report(timestamptz, timestamptz) TO authenticated;

-- 7. Realtime publication for trip_events and crowd_reports (safe/idempotent)
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.trip_events;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.crowd_reports;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
