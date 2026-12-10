import { useState, useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, CheckCircle2, ShieldAlert, Power, Users, X, GitBranch, RotateCw } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useDataStore } from '@/store/dataStore'
import { startTracking, stopTracking } from '@/lib/tracker'
import { calculateBusEta } from '@/lib/eta'
import { advanceTripTrackerState } from '@/lib/tripTracker'
import { updateOffRouteDetour, clearDetourForTrip, getEpisodeDetourMetrics } from '@/lib/detourRouter'
import { getRoutePathSync } from '@/lib/roadRouting'
import { haversine } from '@/lib/geo'
import { localName } from '@/lib/formatters'
import { toast } from '@/components/ui/Toast'
import RouteBadge from '@/components/ui/RouteBadge'
import LiveDot from '@/components/ui/LiveDot'

export default function DriverTripPage() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const location = useLocation()
  const { routeStops, stops } = useDataStore()

  const [trip, setTrip] = useState(location.state?.trip || null)
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  const [currentStatus, setCurrentStatus] = useState('active') // 'active' | 'delayed' | 'breakdown'
  const [crowdLevel, setCrowdLevel] = useState('empty') // 'empty' | 'moderate' | 'full'
  const [gpsData, setGpsData] = useState(null)
  const [distanceKm, setDistanceKm] = useState(0)
  const [networkStatus, setNetworkStatus] = useState('online')
  const [lastSyncTime, setLastSyncTime] = useState(Date.now())
  const [showEndConfirm, setShowEndConfirm] = useState(false)
  const [isEnding, setIsEnding] = useState(false)
  const [wakeLockWarning, setWakeLockWarning] = useState(false)

  // Delay / Breakdown / Diversion Event Modal State
  const [eventModal, setEventModal] = useState({ open: false, type: 'delayed' })
  const [delayReason, setDelayReason] = useState('')
  const [delayMinutes, setDelayMinutes] = useState('')
  const [breakdownNote, setBreakdownNote] = useState('')
  const [diversionNote, setDiversionNote] = useState('')
  const [eventSaving, setEventSaving] = useState(false)
  const [trackerState, setTrackerState] = useState(null)

  const lastCoordsRef = useRef(null)
  const distanceKmRef = useRef(0)
  const trackerStateRef = useRef(null)
  const offRouteEventIdRef = useRef(null)
  const tripDirectionRef = useRef(trip?.direction || 0)

  useEffect(() => {
    tripDirectionRef.current = trip?.direction || 0
  }, [trip?.direction])

  // Load trip from database if navigated directly
  useEffect(() => {
    if (!trip) {
      const loadActive = async () => {
        const { data: { user } } = await supabase.auth.getUser()
        if (!user) {
          navigate('/driver/signin')
          return
        }
        const { data: dRow } = await supabase
          .from('drivers')
          .select('id')
          .eq('profile_id', user.id)
          .maybeSingle()

        if (dRow) {
          const { data: tRow } = await supabase
            .from('trips')
            .select('*, route:routes(*), bus:buses(*)')
            .eq('driver_id', dRow.id)
            .neq('status', 'ended')
            .order('started_at', { ascending: false })
            .limit(1)
            .maybeSingle()

          if (tRow) {
            setTrip(tRow)
            setCurrentStatus(tRow.status || 'active')
            if (tRow.crowd_level) setCrowdLevel(tRow.crowd_level)
            const initialDist = Number(tRow.distance_km) || 0
            setDistanceKm(initialDist)
            distanceKmRef.current = initialDist
          } else {
            navigate('/driver')
          }
        } else {
          navigate('/driver')
        }
      }
      loadActive()
    } else {
      if (trip.crowd_level) setCrowdLevel(trip.crowd_level)
      if (trip.status) setCurrentStatus(trip.status)
      const initialDist = Number(trip.distance_km) || 0
      setDistanceKm(initialDist)
      distanceKmRef.current = initialDist
    }
  }, [trip, navigate])

  // Trip Elapsed Timer
  useEffect(() => {
    if (!trip?.started_at) return
    const startMs = new Date(trip.started_at).getTime()
    const updateTimer = () => {
      setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startMs) / 1000)))
    }
    updateTimer()
    const interval = setInterval(updateTimer, 1000)
    return () => clearInterval(interval)
  }, [trip])

  // Visibility Change / Wake lock listener
  useEffect(() => {
    const handleVisibility = () => {
      setWakeLockWarning(document.visibilityState === 'hidden')
    }
    document.addEventListener('visibilitychange', handleVisibility)
    return () => document.removeEventListener('visibilitychange', handleVisibility)
  }, [])

  const recordOffRouteTransition = async (type, maxDistM = 0) => {
    if (!trip?.id) return
    try {
      if (type === 'start') {
        const { data: evId, error: rpcErr } = await supabase.rpc('driver_record_trip_event', {
          p_trip: trip.id,
          p_event_type: 'off_route',
          p_note: 'Deviated > 100m from saved route',
          p_max_distance_m: Math.round(maxDistM || 0),
        })
        if (!rpcErr && evId) {
          offRouteEventIdRef.current = evId
        } else if (rpcErr) {
          await supabase.from('trips').update({ is_off_route: true, off_route_since: new Date().toISOString() }).eq('id', trip.id)
        }
      } else if (type === 'end') {
        const metrics = getEpisodeDetourMetrics(trip.id)
        let { error: closeErr } = await supabase.rpc('driver_close_off_route_event', {
          p_trip: trip.id,
          p_event_id: offRouteEventIdRef.current || null,
          p_max_distance_m: Math.round(maxDistM || 0),
          p_detour_calculated: Boolean(metrics.detourCalculated),
          p_detour_distance_m: metrics.detourDistanceM ?? null,
          p_osrm_failures: metrics.osrmFailures ?? 0,
        })
        if (closeErr && closeErr.message?.includes('driver_close_off_route_event')) {
          const fallbackClose = await supabase.rpc('driver_close_off_route_event', {
            p_trip: trip.id,
            p_event_id: offRouteEventIdRef.current || null,
            p_max_distance_m: Math.round(maxDistM || 0),
          })
          closeErr = fallbackClose.error
        }
        if (closeErr) {
          await supabase.from('trips').update({ is_off_route: false, off_route_since: null }).eq('id', trip.id)
        }
        offRouteEventIdRef.current = null
      }
    } catch (_) {
      // Non-fatal off-route telemetry failure
    }
  }

  // Start GPS Tracker & accumulate traveled distance + stateful route progress
  useEffect(() => {
    if (!trip?.id) return

    startTracking({
      tripId: trip.id,
      onUpdate: (pos) => {
        const lat = Number(pos.coords.latitude)
        const lng = Number(pos.coords.longitude)
        const rawSpeed = pos.coords.speed != null && Number.isFinite(Number(pos.coords.speed))
          ? Math.round(Number(pos.coords.speed) * 3.6)
          : null

        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          if (lastCoordsRef.current) {
            const deltaKm = haversine(lastCoordsRef.current.lat, lastCoordsRef.current.lng, lat, lng)
            // Only count meaningful movement (>= 5m and <= 2km single jump)
            if (deltaKm >= 0.005 && deltaKm <= 2.0) {
              distanceKmRef.current = Math.round((distanceKmRef.current + deltaKm) * 100) / 100
              setDistanceKm(distanceKmRef.current)
            }
          }
          lastCoordsRef.current = { lat, lng }

          // Advance stateful route progress & off-route detector
          const rStops = routeStops
            .filter((rs) => rs.route_id === trip.route_id)
            .map((rs) => ({
              ...rs,
              stop: stops.find((s) => s.id === rs.stop_id) || { id: rs.stop_id, name_en: 'Stop' },
            }))
            .filter((rs) => rs.stop?.lat != null && rs.stop?.lng != null)

          if (rStops.length > 0) {
            const routePath = getRoutePathSync(trip.route, rStops).polyline
            const prevT = trackerStateRef.current
            const nextT = advanceTripTrackerState(
              prevT,
              {
                tripId: trip.id,
                lat,
                lng,
                updatedAt: new Date().toISOString(),
                direction: tripDirectionRef.current,
              },
              { routeGeometry: routePath, routeStops: rStops }
            )
            trackerStateRef.current = nextT
            setTrackerState(nextT)

            if (prevT?.routeState !== 'OFF_ROUTE' && nextT.routeState === 'OFF_ROUTE') {
              recordOffRouteTransition('start', nextT.maxOffRouteMeters)
            } else if (prevT?.routeState === 'OFF_ROUTE' && nextT.routeState === 'ON_ROUTE') {
              recordOffRouteTransition('end', prevT.maxOffRouteMeters).finally(() => {
                clearDetourForTrip(trip.id)
              })
            }

            if (nextT.routeState === 'OFF_ROUTE') {
              const targetStop = (rStops || [])
                .filter((rs) => !(nextT.passedStopIds || []).includes(rs.stop?.id || rs.stop_id))
                .map((rs) => rs.stop)
                .find(Boolean)
              if (targetStop) {
                updateOffRouteDetour({
                  tripId: trip.id,
                  busPos: { lat, lng },
                  nextStop: targetStop,
                  routeGeometry: routePath,
                  lastOnRouteKm: nextT.lastOnRouteKm ?? 0,
                  direction: tripDirectionRef.current,
                }).catch(() => {})
              }
            }
          }
        }

        setGpsData({
          lat,
          lng,
          speed_kmh: rawSpeed,
        })
        setLastSyncTime(Date.now())
      },
      onError: (err) => {
        console.warn('GPS Tracker error:', err)
      },
      onStatusChange: ({ status }) => {
        setNetworkStatus(status)
        setLastSyncTime(Date.now())
      },
    })

    return () => {
      stopTracking()
    }
  }, [trip?.id, trip?.route_id])

  // Compute Next Stop and Remaining Distance
  const tripMetrics = () => {
    if (!trip || !gpsData) return { nextStop: null, remainingKm: 0, reachedTerminus: false }
    const rStops = routeStops
      .filter((rs) => rs.route_id === trip.route_id)
      .map((rs) => ({
        ...rs,
        stop: stops.find((s) => s.id === rs.stop_id) || { id: rs.stop_id, name_en: 'Stop' },
      }))

    return calculateBusEta({
      busPosition: gpsData,
      routeStops: rStops,
      direction: trip.direction || 0,
      routeGeometry: trip.route?.geometry,
      status: currentStatus,
      trackerState,
    })
  }

  const { nextStop, remainingKm, reachedTerminus } = tripMetrics()

  const recordEvent = async ({ eventType, reason = null, minutes = null, note = null, crowd = null }) => {
    if (!trip) return
    const parsedMins = minutes !== '' && minutes != null ? parseInt(minutes, 10) : null
    const cleanMins = Number.isFinite(parsedMins) && parsedMins > 0 ? parsedMins : null

    try {
      const { error: rpcErr } = await supabase.rpc('driver_record_trip_event', {
        p_trip: trip.id,
        p_event_type: eventType,
        p_reason: reason || null,
        p_delay_minutes: cleanMins,
        p_note: note || null,
        p_crowd_level: crowd || null,
      })

      if (rpcErr) {
        // Fallback if migration 001/006 has not been applied yet
        const updates = {}
        if (eventType === 'delayed') {
          updates.status = 'delayed'
          updates.delay_reason = reason || null
          updates.delay_minutes = cleanMins
        } else if (eventType === 'breakdown') {
          updates.status = 'breakdown'
          updates.breakdown_note = note || null
        } else if (eventType === 'diversion') {
          updates.status = 'diversion'
          updates.diversion_note = note || null
        } else if (eventType === 'resumed') {
          updates.status = 'active'
          updates.delay_reason = null
          updates.delay_minutes = null
          updates.breakdown_note = null
          updates.diversion_note = null
          updates.is_off_route = false
          updates.off_route_since = null
        } else if (eventType === 'crowd' && crowd) {
          updates.crowd_level = crowd
          updates.driver_crowd_level = crowd
          updates.driver_crowd_updated_at = new Date().toISOString()
        }

        const { error: updErr } = await supabase.from('trips').update(updates).eq('id', trip.id)
        if (updErr && updErr.message?.includes('column')) {
          const minimal = eventType === 'crowd'
            ? { crowd_level: crowd }
            : { status: eventType === 'resumed' ? 'active' : (eventType === 'diversion' ? 'delayed' : eventType) }
          await supabase.from('trips').update(minimal).eq('id', trip.id)
        }

        await supabase.from('trip_events').insert({
          trip_id: trip.id,
          event_type: eventType,
          reason: reason || null,
          delay_minutes: cleanMins,
          note: note || null,
          crowd_level: crowd || null,
        })
      }
    } catch (e) {
      console.warn('Failed to record trip event:', e)
    }
  }

  const handleStatusButtonClick = async (newStatus) => {
    if (!trip) return
    if (newStatus === 'active') {
      if (currentStatus === 'active') return
      setCurrentStatus('active')
      await recordEvent({ eventType: 'resumed', note: 'Service resumed' })
      toast.success(t('driver.status_resumed', 'Trip status updated: Resumed'))
      return
    }

    if (newStatus === 'delayed') {
      setDelayReason('')
      setDelayMinutes('')
      setEventModal({ open: true, type: 'delayed' })
      return
    }

    if (newStatus === 'diversion') {
      setDiversionNote('')
      setEventModal({ open: true, type: 'diversion' })
      return
    }

    if (newStatus === 'breakdown') {
      setBreakdownNote('')
      setEventModal({ open: true, type: 'breakdown' })
    }
  }

  const handleConfirmEventModal = async (e) => {
    e.preventDefault()
    if (!trip) return
    setEventSaving(true)
    if (eventModal.type === 'delayed') {
      setCurrentStatus('delayed')
      await recordEvent({
        eventType: 'delayed',
        reason: delayReason.trim() || 'Traffic / operational delay',
        minutes: delayMinutes,
      })
      toast.info(t('driver.delay_recorded', 'Delay recorded and commuters notified'))
    } else if (eventModal.type === 'diversion') {
      setCurrentStatus('diversion')
      await recordEvent({
        eventType: 'diversion',
        note: diversionNote.trim() || 'Temporary route diversion',
      })
      toast.info(t('driver.diversion_recorded', 'Diversion recorded and commuters notified'))
    } else {
      setCurrentStatus('breakdown')
      await recordEvent({
        eventType: 'breakdown',
        note: breakdownNote.trim() || 'Mechanical breakdown',
      })
      toast.error(t('driver.breakdown_recorded', 'Breakdown reported'))
    }
    setEventSaving(false)
    setEventModal({ open: false, type: 'delayed' })
  }

  const handleSwitchDirection = async () => {
    if (!trip?.id) return
    const nextDir = (trip.direction || 0) === 0 ? 1 : 0
    try {
      const { error: rpcErr } = await supabase.rpc('driver_switch_direction', {
        p_trip: trip.id,
        p_direction: nextDir,
      })
      if (rpcErr) {
        await supabase.from('trips').update({ direction: nextDir }).eq('id', trip.id)
      }
      tripDirectionRef.current = nextDir
      trackerStateRef.current = null
      setTrackerState(null)
      setTrip((prev) => (prev ? { ...prev, direction: nextDir } : prev))
      toast.success(
        nextDir === 1
          ? t('driver.switched_return', 'Switched to Return direction')
          : t('driver.switched_forward', 'Switched to Forward direction')
      )
    } catch (_) {
      toast.error(t('toast.network_error', 'Could not switch direction'))
    }
  }

  const handleCrowdChange = async (newCrowd) => {
    if (!trip) return
    setCrowdLevel(newCrowd)
    await recordEvent({ eventType: 'crowd', crowd: newCrowd })
    toast.success(t('driver.crowd_updated', 'Crowd level updated'))
  }

  const handleEndTrip = async () => {
    if (!trip) return
    setIsEnding(true)
    stopTracking()
    if (trackerStateRef.current?.routeState === 'OFF_ROUTE') {
      await recordOffRouteTransition('end', trackerStateRef.current.maxOffRouteMeters)
    }
    clearDetourForTrip(trip.id)
    const payload = {
      status: 'ended',
      ended_at: new Date().toISOString(),
      distance_km: distanceKmRef.current,
      is_off_route: false,
      off_route_since: null,
    }
    try {
      const { error } = await supabase
        .from('trips')
        .update(payload)
        .eq('id', trip.id)

      if (error && (error.message?.includes('distance_km') || error.message?.includes('is_off_route'))) {
        await supabase
          .from('trips')
          .update({ status: 'ended', ended_at: payload.ended_at })
          .eq('id', trip.id)
      }

      navigate('/driver/history')
    } catch (e) {
      console.warn('Failed ending trip:', e)
      setIsEnding(false)
    }
  }

  const formatTimer = (sec) => {
    const h = Math.floor(sec / 3600)
    const m = Math.floor((sec % 3600) / 60)
    const s = sec % 60
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  }

  const formatLastSync = () => {
    const diffSec = Math.round((Date.now() - lastSyncTime) / 1000)
    if (diffSec < 5) return t('driver.just_now', 'just now')
    if (diffSec < 60) return `${diffSec}s ago`
    return `${Math.floor(diffSec / 60)}m ago`
  }

  if (!trip) return null

  const isInterrupted = currentStatus === 'delayed' || currentStatus === 'breakdown' || currentStatus === 'diversion'

  return (
    <div className="flex-1 flex flex-col justify-between space-y-4">
      {/* Wake Lock Tab Hidden Warning Banner */}
      {wakeLockWarning && (
        <div className="p-3 bg-danger text-white rounded-input text-xs font-bold flex items-center gap-2 animate-pulse">
          <AlertTriangle className="w-5 h-5 shrink-0" />
          <span>{t('driver.wake_warning', 'Keep this screen open! Background GPS broadcasting may be paused by your browser.')}</span>
        </div>
      )}

      {/* Reached Terminus Turnaround Banner */}
      {reachedTerminus && (
        <div className="p-3.5 bg-sky-50 dark:bg-surface-2 border border-cobalt-500/40 rounded-card flex items-center justify-between gap-3 shadow-soft">
          <div className="min-w-0">
            <span className="text-xs font-extrabold text-brand block">
              {t('live.reached_terminus', 'Reached terminus')}
            </span>
            <span className="text-[11px] text-muted block">
              {trip.route?.two_way
                ? t('driver.turnaround_prompt', 'Switch to return direction for the return trip, or end trip.')
                : t('driver.end_when_ready', 'End trip when passengers have alighted.')}
            </span>
          </div>
          {trip.route?.two_way && (
            <button
              type="button"
              onClick={handleSwitchDirection}
              className="px-3 py-2 rounded-pill bg-cobalt-500 text-white text-xs font-extrabold flex items-center gap-1.5 shrink-0 cursor-pointer hover:opacity-90"
            >
              <RotateCw className="w-3.5 h-3.5" />
              <span>{t('driver.switch_direction', 'Switch direction')}</span>
            </button>
          )}
        </div>
      )}

      {/* Top Header Card */}
      <div className="p-4 bg-surface rounded-card border border-line shadow-soft flex items-center justify-between">
        <div className="flex items-center gap-3 min-w-0">
          <RouteBadge code={trip.route?.code} color={trip.route?.color} size="lg" />
          <div className="min-w-0">
            <h2 className="text-base font-extrabold text-text font-heading leading-tight truncate">
              {localName(trip.route, i18n.language)}
            </h2>
            <div className="flex items-center gap-2 mt-1 flex-wrap">
              <span className="text-xs font-mono font-bold text-muted">
                {trip.bus?.reg_no || '---'}
              </span>
              <span className="text-[10px] px-2 py-0.5 rounded-pill bg-surface-2 text-brand font-bold uppercase tracking-wider">
                {trip.direction === 0 ? t('driver.forward', 'Forward') : t('driver.return', 'Return')}
              </span>
              {trackerState?.routeState === 'OFF_ROUTE' && (
                <span className="text-[10px] px-2 py-0.5 rounded-pill bg-amber-100 text-[#7A4D00] dark:bg-amber-950/60 dark:text-amber-300 font-bold">
                  {t('live.off_route', 'Off route')}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Live GPS Status */}
        <div className="flex items-center gap-1.5 px-3 py-1.5 bg-surface-2 border border-line rounded-pill shrink-0">
          <LiveDot />
          <span className="text-xs font-bold text-text">
            {networkStatus === 'reconnecting' ? t('live.reconnecting', 'Reconnecting') : t('driver.gps_live', 'GPS Live')}
          </span>
        </div>
      </div>

      {/* Live Distance & Next Stop Metrics */}
      <div className="grid grid-cols-2 gap-3">
        <div className="p-4 bg-surface rounded-card border border-line shadow-soft flex flex-col justify-between">
          <span className="text-[11px] font-bold text-muted uppercase tracking-wider block">
            {t('live.next_stop', 'Next Stop')}
          </span>
          <p className="text-base font-extrabold text-text font-heading truncate my-1">
            {reachedTerminus
              ? t('live.reached_terminus', 'Reached terminus')
              : localName(nextStop?.stop, i18n.language) || t('driver.en_route', 'En route')}
          </p>
          <span className="text-xs font-bold text-brand">
            {Number.isFinite(remainingKm) ? remainingKm : 0} km • {distanceKm} km {t('driver.covered', 'covered')}
          </span>
        </div>

        <div className="p-4 bg-surface rounded-card border border-line shadow-soft flex flex-col justify-between">
          <span className="text-[11px] font-bold text-muted uppercase tracking-wider block">
            {t('driver.trip_duration', 'Trip Duration')}
          </span>
          <p className="text-xl font-extrabold text-text font-heading my-1">
            {formatTimer(elapsedSeconds)}
          </p>
          <span className="text-xs text-muted">
            {gpsData?.speed_kmh && gpsData.speed_kmh > 1 ? `${gpsData.speed_kmh} km/h • ` : ''}
            {t('driver.sync_label', 'Sync')}: {formatLastSync()}
          </span>
        </div>
      </div>

      {/* Driver Status Buttons (64px Min Touch Targets) */}
      <div className="space-y-2">
        <span className="text-[11px] font-bold uppercase tracking-wider text-muted block">
          {t('driver.update_status', 'Update Transit Status')}
        </span>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <button
            type="button"
            onClick={() => handleStatusButtonClick('active')}
            className={`min-h-[64px] rounded-input font-extrabold text-sm border flex flex-col items-center justify-center gap-1 active:scale-98 transition cursor-pointer ${
              currentStatus === 'active'
                ? 'bg-success text-white border-success shadow-soft'
                : 'bg-surface text-text border-line hover:border-brand'
            }`}
          >
            <CheckCircle2 className="w-5 h-5" />
            <span>{isInterrupted ? t('driver.resumed', 'Resumed') : t('driver.on_time', 'On Time')}</span>
          </button>

          <button
            type="button"
            onClick={() => handleStatusButtonClick('delayed')}
            className={`min-h-[64px] rounded-input font-extrabold text-sm border flex flex-col items-center justify-center gap-1 active:scale-98 transition cursor-pointer ${
              currentStatus === 'delayed'
                ? 'bg-amber-500 text-navy-900 border-amber-500 shadow-soft on-amber font-bold'
                : 'bg-surface text-text border-line hover:border-amber-500'
            }`}
            style={currentStatus === 'delayed' ? { color: 'var(--on-amber)' } : {}}
          >
            <AlertTriangle className="w-5 h-5" />
            <span>{t('live.delayed', 'Delayed')}</span>
          </button>

          <button
            type="button"
            onClick={() => handleStatusButtonClick('diversion')}
            className={`min-h-[64px] rounded-input font-extrabold text-sm border flex flex-col items-center justify-center gap-1 active:scale-98 transition cursor-pointer ${
              currentStatus === 'diversion'
                ? 'bg-amber-500 text-navy-900 border-amber-500 shadow-soft on-amber font-bold'
                : 'bg-surface text-text border-line hover:border-amber-500'
            }`}
            style={currentStatus === 'diversion' ? { color: 'var(--on-amber)' } : {}}
          >
            <GitBranch className="w-5 h-5" />
            <span>{t('live.diversion', 'Diversion')}</span>
          </button>

          <button
            type="button"
            onClick={() => handleStatusButtonClick('breakdown')}
            className={`min-h-[64px] rounded-input font-extrabold text-sm border flex flex-col items-center justify-center gap-1 active:scale-98 transition cursor-pointer ${
              currentStatus === 'breakdown'
                ? 'bg-danger text-white border-danger shadow-soft'
                : 'bg-surface text-text border-line hover:border-danger'
            }`}
          >
            <ShieldAlert className="w-5 h-5" />
            <span>{t('live.breakdown', 'Breakdown')}</span>
          </button>
        </div>
      </div>

      {/* Crowd Selector (3 big buttons) */}
      <div className="space-y-2">
        <span className="text-[11px] font-bold uppercase tracking-wider text-muted block">
          {t('driver.bus_crowd_level', 'Bus Crowd Level')}
        </span>
        <div className="grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={() => handleCrowdChange('empty')}
            className={`min-h-[56px] rounded-input font-bold text-xs border flex flex-col items-center justify-center gap-1 active:scale-98 transition cursor-pointer ${
              crowdLevel === 'empty'
                ? 'on-brand border-transparent shadow-soft font-extrabold'
                : 'bg-surface text-text border-line hover:border-brand'
            }`}
            style={crowdLevel === 'empty' ? { background: 'var(--gradient-brand)', color: 'var(--on-brand)' } : {}}
          >
            <Users className="w-4 h-4" />
            <span>{t('crowd.empty', 'Seats Free')}</span>
          </button>

          <button
            type="button"
            onClick={() => handleCrowdChange('moderate')}
            className={`min-h-[56px] rounded-input font-bold text-xs border flex flex-col items-center justify-center gap-1 active:scale-98 transition cursor-pointer ${
              crowdLevel === 'moderate'
                ? 'bg-amber-500 text-navy-900 border-amber-500 shadow-soft on-amber font-extrabold'
                : 'bg-surface text-text border-line hover:border-amber-500'
            }`}
            style={crowdLevel === 'moderate' ? { color: 'var(--on-amber)' } : {}}
          >
            <Users className="w-4 h-4" />
            <span>{t('crowd.moderate', 'Filling Up')}</span>
          </button>

          <button
            type="button"
            onClick={() => handleCrowdChange('full')}
            className={`min-h-[56px] rounded-input font-bold text-xs border flex flex-col items-center justify-center gap-1 active:scale-98 transition cursor-pointer ${
              crowdLevel === 'full'
                ? 'bg-danger text-white border-danger shadow-soft font-extrabold'
                : 'bg-surface text-text border-line hover:border-danger'
            }`}
          >
            <Users className="w-4 h-4" />
            <span>{t('crowd.full', 'Packed')}</span>
          </button>
        </div>
      </div>

      {/* End Trip Button */}
      <div className="pt-2">
        <button
          type="button"
          onClick={() => setShowEndConfirm(true)}
          className="w-full min-h-[56px] bg-danger text-white font-extrabold text-base rounded-pill shadow-soft hover:bg-danger/90 active:scale-98 transition flex items-center justify-center gap-2 cursor-pointer"
        >
          <Power className="w-5 h-5" />
          <span>{t('driver.end_trip', 'END TRIP')}</span>
        </button>
      </div>

      {/* Delay / Breakdown Reason Modal */}
      {eventModal.open && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-4 animate-fade-in">
          <form
            onSubmit={handleConfirmEventModal}
            className="w-full max-w-sm bg-surface rounded-sheet p-5 space-y-4 shadow-xl border border-line text-left"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-text font-heading">
                {eventModal.type === 'delayed'
                  ? t('driver.mark_delayed', 'Report Delay')
                  : eventModal.type === 'diversion'
                    ? t('driver.mark_diversion', 'Report Diversion')
                    : t('driver.mark_breakdown', 'Report Breakdown')}
              </h3>
              <button
                type="button"
                onClick={() => setEventModal({ open: false, type: 'delayed' })}
                className="p-1 text-muted hover:text-text cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {eventModal.type === 'delayed' ? (
              <>
                <div className="space-y-2">
                  <label className="block text-xs font-bold text-text">
                    {t('driver.delay_reason', 'Reason')}
                  </label>
                  <div className="flex flex-wrap gap-1.5">
                    {['Traffic congestion', 'Road work', 'Heavy rain', 'Signal delay'].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setDelayReason(preset)}
                        className={`px-2.5 py-1 rounded-pill text-[11px] font-bold border transition cursor-pointer ${
                          delayReason === preset
                            ? 'bg-cobalt-500 text-white border-cobalt-500'
                            : 'bg-surface-2 text-text border-line hover:border-brand'
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                  <input
                    type="text"
                    value={delayReason}
                    onChange={(e) => setDelayReason(e.target.value)}
                    placeholder={t('driver.delay_reason_placeholder', 'e.g. Heavy traffic near circle')}
                    className="w-full h-11 px-3 bg-surface-2 border border-line rounded-input text-xs text-text focus:outline-none focus:border-brand"
                  />
                </div>

                <div className="space-y-2">
                  <label className="block text-xs font-bold text-text">
                    {t('driver.delay_minutes_optional', 'Estimated delay (minutes, optional)')}
                  </label>
                  <div className="flex gap-1.5">
                    {['5', '10', '15', '30'].map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setDelayMinutes(m)}
                        className={`flex-1 py-1.5 rounded-input text-xs font-bold border transition cursor-pointer ${
                          delayMinutes === m
                            ? 'bg-amber-500 text-navy-900 border-amber-500'
                            : 'bg-surface-2 text-text border-line hover:border-brand'
                        }`}
                      >
                        +{m}m
                      </button>
                    ))}
                  </div>
                  <input
                    type="number"
                    min="1"
                    max="180"
                    value={delayMinutes}
                    onChange={(e) => setDelayMinutes(e.target.value)}
                    placeholder="e.g. 10"
                    className="w-full h-11 px-3 bg-surface-2 border border-line rounded-input text-xs text-text focus:outline-none focus:border-brand"
                  />
                </div>
              </>
            ) : eventModal.type === 'diversion' ? (
              <div className="space-y-2">
                <label className="block text-xs font-bold text-text">
                  {t('driver.diversion_note_label', 'Diversion details')}
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {['Road construction', 'Festival procession', 'Waterlogging', 'Police traffic diversion'].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setDiversionNote(preset)}
                      className={`px-2.5 py-1 rounded-pill text-[11px] font-bold border transition cursor-pointer ${
                        diversionNote === preset
                          ? 'bg-amber-500 text-navy-900 border-amber-500'
                          : 'bg-surface-2 text-text border-line hover:border-amber-500'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <textarea
                  rows={2}
                  value={diversionNote}
                  onChange={(e) => setDiversionNote(e.target.value)}
                  placeholder={t('driver.diversion_note_placeholder', 'e.g. Detour via Shirur Park due to road work')}
                  className="w-full p-3 bg-surface-2 border border-line rounded-input text-xs text-text focus:outline-none focus:border-amber-500"
                />
              </div>
            ) : (
              <div className="space-y-2">
                <label className="block text-xs font-bold text-text">
                  {t('driver.breakdown_note', 'Breakdown note')}
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {['Tyre puncture', 'Engine issue', 'Battery / electrical', 'Awaiting backup bus'].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setBreakdownNote(preset)}
                      className={`px-2.5 py-1 rounded-pill text-[11px] font-bold border transition cursor-pointer ${
                        breakdownNote === preset
                          ? 'bg-danger text-white border-danger'
                          : 'bg-surface-2 text-text border-line hover:border-danger'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <textarea
                  rows={2}
                  value={breakdownNote}
                  onChange={(e) => setBreakdownNote(e.target.value)}
                  placeholder={t('driver.breakdown_note_placeholder', 'Describe the issue...')}
                  className="w-full p-3 bg-surface-2 border border-line rounded-input text-xs text-text focus:outline-none focus:border-danger"
                />
              </div>
            )}

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setEventModal({ open: false, type: 'delayed' })}
                className="flex-1 py-2.5 bg-surface-2 text-text font-bold text-xs rounded-pill hover:bg-line transition cursor-pointer"
              >
                {t('common.cancel', 'Cancel')}
              </button>
              <button
                type="submit"
                disabled={eventSaving}
                className={`flex-1 py-2.5 font-bold text-xs rounded-pill transition cursor-pointer ${
                  eventModal.type === 'delayed' || eventModal.type === 'diversion'
                    ? 'bg-amber-500 text-navy-900'
                    : 'bg-danger text-white'
                }`}
              >
                {eventSaving ? t('common.loading', 'Saving...') : t('common.submit', 'Submit')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirm End Trip Dialog */}
      {showEndConfirm && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-5 animate-fade-in">
          <div className="w-full max-w-sm bg-surface rounded-sheet p-6 text-center space-y-4 shadow-xl border border-line">
            <div className="w-12 h-12 rounded-full bg-danger/10 text-danger flex items-center justify-center mx-auto">
              <Power className="w-6 h-6" />
            </div>
            <h3 className="text-lg font-extrabold text-text font-heading">{t('driver.end_trip_confirm', 'End Current Trip?')}</h3>
            <p className="text-xs text-muted leading-relaxed">
              {t('driver.end_trip_desc', 'This will stop GPS broadcasting and remove your bus from passenger live tracking.')}
            </p>
            <div className="flex gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowEndConfirm(false)}
                className="flex-1 py-3 bg-surface-2 text-text font-bold text-xs rounded-pill hover:bg-line transition cursor-pointer"
              >
                {t('common.cancel', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={isEnding}
                onClick={handleEndTrip}
                className="flex-1 py-3 bg-danger text-white font-bold text-xs rounded-pill hover:opacity-90 active:scale-98 transition cursor-pointer"
              >
                {isEnding ? t('driver.ending', 'Ending...') : t('driver.yes_end', 'Yes, End Trip')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
