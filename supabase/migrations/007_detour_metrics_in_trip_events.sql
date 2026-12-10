-- ============================================================================
-- MIGRATION 007: Off-Route Detour Telemetry Metrics in trip_events
-- Idempotent: safe to re-run in Supabase SQL Editor.
-- Run order: 7th (after 006_diversion_and_off_route_events.sql).
-- ============================================================================

-- 1. Add detour metrics columns to public.trip_events
ALTER TABLE public.trip_events
  ADD COLUMN IF NOT EXISTS detour_calculated boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS detour_distance_m int,
  ADD COLUMN IF NOT EXISTS osrm_failures int NOT NULL DEFAULT 0;

-- 2. Extend driver_close_off_route_event RPC with detour telemetry parameters
-- Drop older 3-arg overload cleanly if needed before creating extended signature with defaults
DROP FUNCTION IF EXISTS public.driver_close_off_route_event(uuid, uuid, int);

CREATE OR REPLACE FUNCTION public.driver_close_off_route_event(
  p_trip uuid,
  p_event_id uuid DEFAULT NULL,
  p_max_distance_m int DEFAULT NULL,
  p_detour_calculated boolean DEFAULT false,
  p_detour_distance_m int DEFAULT NULL,
  p_osrm_failures int DEFAULT 0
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
        max_distance_m = GREATEST(coalesce(max_distance_m, 0), coalesce(p_max_distance_m, 0)),
        detour_calculated = coalesce(detour_calculated, false) OR coalesce(p_detour_calculated, false),
        detour_distance_m = coalesce(p_detour_distance_m, detour_distance_m),
        osrm_failures = GREATEST(coalesce(osrm_failures, 0), coalesce(p_osrm_failures, 0))
    WHERE id = p_event_id AND trip_id = p_trip AND event_type = 'off_route';
  ELSE
    UPDATE public.trip_events
    SET ended_at = coalesce(ended_at, now()),
        max_distance_m = GREATEST(coalesce(max_distance_m, 0), coalesce(p_max_distance_m, 0)),
        detour_calculated = coalesce(detour_calculated, false) OR coalesce(p_detour_calculated, false),
        detour_distance_m = coalesce(p_detour_distance_m, detour_distance_m),
        osrm_failures = GREATEST(coalesce(osrm_failures, 0), coalesce(p_osrm_failures, 0))
    WHERE trip_id = p_trip AND event_type = 'off_route' AND ended_at IS NULL;
  END IF;

  UPDATE public.trips
  SET is_off_route = false,
      off_route_since = NULL
  WHERE id = p_trip;
END $$;

GRANT EXECUTE ON FUNCTION public.driver_close_off_route_event(uuid, uuid, int, boolean, int, int) TO authenticated;
