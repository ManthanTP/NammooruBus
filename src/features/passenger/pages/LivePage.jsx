import { useState, useMemo, useEffect, useRef } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { motion, AnimatePresence } from 'framer-motion'
import {
  Users,
  ChevronRight,
  RefreshCw,
  LogIn,
  X,
  Navigation,
  Footprints,
  MapPinOff,
  AlertTriangle,
  ShieldAlert,
  GitBranch,
  Check,
} from 'lucide-react'
import { useLiveStore } from '@/store/liveStore'
import { useDataStore } from '@/store/dataStore'
import { useMapStore } from '@/store/mapStore'
import { useAuthStore } from '@/store/authStore'
import { useLocationStore } from '@/store/locationStore'
import { useToastStore } from '@/components/ui/Toast'
import { localName } from '@/lib/formatters'
import { haversine } from '@/lib/geo'
import { useBoardingComparison, formatDistanceLabel } from '@/hooks/useBoardingComparison'
import RouteBadge from '@/components/ui/RouteBadge'
import CrowdMeter from '@/components/ui/CrowdMeter'
import Countdown from '@/components/ui/Countdown'
import EmptyState from '@/components/ui/EmptyState'
import LiveDot from '@/components/ui/LiveDot'
import MapCard from '@/components/map/MapCard'
import UserBusComparison from '@/features/passenger/components/UserBusComparison'
import LocationBanner from '@/components/ui/LocationBanner'
import LocationPermissionModal from '@/components/ui/LocationPermissionModal'

export default function LivePage() {
  const { t, i18n } = useTranslation()
  const [searchParams] = useSearchParams()
  const initialRouteFilter = searchParams.get('route')
  const fromParam = searchParams.get('from')
  const tripParam = searchParams.get('trip')

  const { user } = useAuthStore()
  const { routes, routeStops, stops, schedules } = useDataStore()
  const {
    trips,
    selectedTripId,
    setSelectedTripId,
    isReconnecting,
    reportCrowd,
  } = useLiveStore()
  const { setView, setCenter, clearMap } = useMapStore()
  const { position: userPos, status: locationStatus, start: startLocation } = useLocationStore()
  const { addToast } = useToastStore()

  const [selectedRouteCode, setSelectedRouteCode] = useState(initialRouteFilter || 'all')
  const [showCrowdModal, setShowCrowdModal] = useState(false)
  const [crowdReporting, setCrowdReporting] = useState(false)
  const [crowdError, setCrowdError] = useState(null)
  const [showLocationModal, setShowLocationModal] = useState(false)
  const autoSelectedOnceRef = useRef(false)

  // Determine passenger's chosen boarding stop (from ?from= or stored journey)
  const chosenBoardingStopId = useMemo(() => {
    if (fromParam) return fromParam
    try {
      const stored = sessionStorage.getItem('nb_current_journey')
      if (stored) {
        const parsed = JSON.parse(stored)
        return parsed?.legs?.[0]?.fromStop?.id || null
      }
    } catch (_) { }
    return null
  }, [fromParam])

  // Clear stale map polylines from previous pages on mount
  useEffect(() => {
    clearMap()
    return () => clearMap()
  }, [clearMap])

  // Apply ?trip= parameter if present
  useEffect(() => {
    if (tripParam && trips.length > 0) {
      const match = trips.find((t) => t.id === tripParam)
      if (match) {
        setSelectedTripId(match.id)
        if (match.route?.code) {
          setSelectedRouteCode(match.route.code)
        }
        autoSelectedOnceRef.current = true
      }
    }
  }, [tripParam, trips, setSelectedTripId])

  const filteredTrips = useMemo(() => {
    if (selectedRouteCode === 'all') return trips
    return trips.filter((t) => t.route?.code === selectedRouteCode)
  }, [trips, selectedRouteCode])

  // Auto-select first matching bus ONLY once on initial entry if none selected
  useEffect(() => {
    if (!autoSelectedOnceRef.current && !selectedTripId && filteredTrips.length > 0) {
      autoSelectedOnceRef.current = true
      setSelectedTripId(filteredTrips[0].id)
    }
  }, [filteredTrips, selectedTripId, setSelectedTripId])

  const selectedTrip = useMemo(() => {
    if (!selectedTripId) return null
    return trips.find((t) => t.id === selectedTripId) || null
  }, [trips, selectedTripId])

  // If no bus is selected, center map near user or default city center
  useEffect(() => {
    if (!selectedTrip && userPos?.lat != null && userPos?.lng != null) {
      const fn = setView || setCenter
      if (typeof fn === 'function') {
        fn([Number(userPos.lat), Number(userPos.lng)], 14)
      }
    }
  }, [selectedTrip, userPos, setView, setCenter])

  const hasValidUserPos =
    userPos?.lat != null &&
    userPos?.lng != null &&
    Number.isFinite(Number(userPos.lat)) &&
    Number.isFinite(Number(userPos.lng))

  const isLocationDenied =
    locationStatus === 'denied' || locationStatus === 'unavailable' || !hasValidUserPos

  const comparison = useBoardingComparison({
    userPos,
    selectedTrip,
    stops,
    routeStops,
    routes,
    schedules,
    trips,
    boardingStopId: chosenBoardingStopId,
  })

  const tripDetails = useMemo(() => {
    if (!selectedTrip || !selectedTrip.position || !comparison?.nextStopEta) return null

    const etaResult = comparison.nextStopEta
    const now = Date.now()
    const updatedAt = selectedTrip.position?.updated_at
      ? new Date(selectedTrip.position.updated_at).getTime()
      : now
    const ageSeconds = Math.max(0, Math.floor((now - updatedAt) / 1000))

    return {
      nextStop: etaResult.nextStop,
      boardingStop: comparison.boardingStop,
      etaMinutes: comparison.reachedTerminus
        ? null
        : Number.isFinite(etaResult.etaMinutes)
          ? etaResult.etaMinutes
          : 1,
      progressPercent: Number.isFinite(etaResult.progressPercent) ? Math.round(etaResult.progressPercent) : 0,
      isRealSpeed: etaResult.isRealSpeed,
      displaySpeedKmh: etaResult.displaySpeedKmh,
      isStationary: etaResult.isStationary,
      isOffRoute: comparison.isOffRoute,
      isApproxEta: Boolean(etaResult.isApproxEta || comparison.isOffRoute),
      reachedTerminus: comparison.reachedTerminus,
      stopStatuses: comparison.stopStatuses || [],
      walkInfo: hasValidUserPos ? comparison.walkInfo : null,
      isStale: ageSeconds > 60,
      ageMinutes: Math.floor(ageSeconds / 60),
      updatedSecondsAgo: comparison.updatedSecondsAgo ?? ageSeconds,
    }
  }, [selectedTrip, comparison, hasValidUserPos])

  const filterChips = useMemo(() => {
    const list = [{ key: 'all', code: t('live.all_buses', 'All Buses') }]
    const seen = new Set()
    for (const tr of trips) {
      const code = tr.route?.code
      if (code && !seen.has(code)) {
        seen.add(code)
        list.push({ key: code, code: `${t('live.route_prefix', 'Route')} ${code}` })
      }
    }
    return list
  }, [trips, t])

  const handleReportCrowd = async (level) => {
    if (!user) {
      setCrowdError('login_required')
      return
    }
    if (!selectedTrip?.id) return
    setCrowdReporting(true)
    setCrowdError(null)
    try {
      const res = await reportCrowd(selectedTrip.id, level)
      if (res.success) {
        addToast(t('passenger.crowd_reported_success') || 'Thank you for reporting crowd level!', 'success')
        setShowCrowdModal(false)
      } else if (res.rateLimited) {
        setCrowdError('rate_limited')
      } else {
        setCrowdError('failed')
      }
    } catch (e) {
      setCrowdError('failed')
    } finally {
      setCrowdReporting(false)
    }
  }

  const effectiveCrowd = selectedTrip?.effective_crowd ?? selectedTrip?.crowd_level ?? 'unknown'

  return (
    <div className="space-y-3.5 pb-6">
      {/* 1. Header with LiveDot */}
      <div className="flex items-center justify-between pt-1">
        <div className="flex items-center gap-2">
          <LiveDot />
          <h1 className="font-heading font-extrabold text-xl text-ink-950 tracking-tight">
            {t('live.title', 'Live Buses')}
          </h1>
          <span className="text-xs font-bold text-cobalt-500 bg-sky-100 px-2.5 py-0.5 rounded-full">
            {trips.length} {t('live.active_label', 'active')}
          </span>
        </div>

        {isReconnecting && (
          <div className="flex items-center gap-1.5 text-xs font-bold text-[#7A4D00] dark:text-amber-300 bg-amber-100 dark:bg-amber-950/60 px-2.5 py-1 rounded-full">
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            <span>{t('live.reconnecting', 'Reconnecting')}</span>
          </div>
        )}
      </div>

      {/* 2. Map Card (Height 300px per Section 6) */}
      <MapCard height={300} title={t('live.map_title', 'Live Bus Map')} />

      {/* 3. Location Banner */}
      <LocationBanner />

      {/* 4. Leave-Now Comparison Panel */}
      {selectedTrip && (
        <UserBusComparison
          userPos={userPos}
          selectedTrip={selectedTrip}
          stops={stops}
          routeStops={routeStops}
          schedules={schedules}
          boardingStopId={chosenBoardingStopId}
        />
      )}

      {/* 5. Route Filter Chips */}
      <div className="flex gap-2 overflow-x-auto pb-1 no-scrollbar select-none">
        {filterChips.map((chip) => {
          const isSelected = selectedRouteCode === chip.key
          return (
            <button
              key={chip.key}
              type="button"
              onClick={() => setSelectedRouteCode(chip.key)}
              className={`relative px-3.5 py-1.5 rounded-full text-xs font-bold transition-all shrink-0 active:scale-95 ${
                isSelected
                  ? 'text-white shadow-xs'
                  : 'text-muted bg-surface border border-line hover:text-text'
              }`}
              style={isSelected ? { background: 'var(--gradient-brand)' } : {}}
            >
              {chip.code}
            </button>
          )
        })}
      </div>

      {/* 6. Selected Bus Detail Card */}
      {selectedTrip && tripDetails ? (
        <div
          className="p-4 bg-surface rounded-[20px] border border-line space-y-3.5"
          style={{ boxShadow: 'var(--shadow-soft)' }}
        >
          {/* Header */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <RouteBadge code={selectedTrip.route?.code} size="md" />
              <div className="min-w-0">
                <h3 className="text-xs font-bold font-heading text-ink-950 truncate">
                  {localName(selectedTrip.route, i18n.language)}
                </h3>
                <span className="text-[10px] text-muted font-mono block">
                  {t('live.bus_prefix', 'Bus')}: {selectedTrip.bus?.reg_no || '---'}
                  {tripDetails.isRealSpeed && tripDetails.displaySpeedKmh
                    ? ` • ${tripDetails.displaySpeedKmh} km/h`
                    : selectedTrip.status === 'breakdown'
                      ? ` • ${t('live.stopped_status', 'Stopped')}`
                      : ''}
                  {tripDetails.updatedSecondsAgo != null
                    ? ` • ${t('live.updated_seconds_ago', { secs: tripDetails.updatedSecondsAgo, defaultValue: `Updated ${tripDetails.updatedSecondsAgo}s ago` })}`
                    : ''}
                </span>
              </div>
            </div>

            {/* Status Chip */}
            <div className="shrink-0 flex items-center gap-1">
              {selectedTrip.status === 'breakdown' ? (
                <span className="px-2.5 py-0.5 bg-danger/15 text-danger text-[10px] font-bold rounded-full inline-flex items-center gap-1">
                  <ShieldAlert className="w-3 h-3" />
                  <span>{t('live.breakdown', 'Breakdown')}</span>
                </span>
              ) : selectedTrip.status === 'diversion' ? (
                <span className="px-2.5 py-0.5 bg-amber-100 text-[#7A4D00] dark:bg-amber-950/60 dark:text-amber-300 text-[10px] font-bold rounded-full inline-flex items-center gap-1">
                  <GitBranch className="w-3 h-3" />
                  <span>{t('live.diversion', 'Diversion')}</span>
                </span>
              ) : tripDetails.isOffRoute ? (
                <span className="px-2.5 py-0.5 bg-amber-100 text-[#7A4D00] dark:bg-amber-950/60 dark:text-amber-300 text-[10px] font-bold rounded-full inline-flex items-center gap-1">
                  <GitBranch className="w-3 h-3" />
                  <span>{t('live.off_route', 'Off route')}</span>
                </span>
              ) : tripDetails.reachedTerminus ? (
                <span className="px-2.5 py-0.5 bg-sky-100 text-cobalt-500 text-[10px] font-bold rounded-full">
                  {t('live.reached_terminus', 'Reached terminus')}
                </span>
              ) : selectedTrip.status === 'delayed' ? (
                <span className="px-2.5 py-0.5 bg-amber-100 text-[#7A4D00] dark:bg-amber-950/60 dark:text-amber-300 text-[10px] font-bold rounded-full inline-flex items-center gap-1">
                  <AlertTriangle className="w-3 h-3" />
                  <span>{t('live.delayed', 'Delayed')}</span>
                </span>
              ) : tripDetails.isStale ? (
                <span className="px-2.5 py-0.5 bg-sky-100 text-muted text-[10px] font-bold rounded-full">
                  {t('live.last_seen', { mins: tripDetails.ageMinutes, defaultValue: `Last seen ${tripDetails.ageMinutes}m ago` })}
                </span>
              ) : (
                <span className="px-2.5 py-0.5 bg-amber-500 text-navy-900 text-[10px] font-bold rounded-full flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-navy-900 animate-pulse" />
                  <span>{t('live.on_time', 'On time')}</span>
                </span>
              )}
            </div>
          </div>

          {/* Diversion or Off-Route Notice Banner (Diversion note takes priority over generic off-route notice) */}
          {selectedTrip.status === 'diversion' ? (
            <div className="p-2.5 bg-amber-100/70 dark:bg-amber-950/40 border border-amber-500/30 rounded-[12px] text-xs text-[#7A4D00] dark:text-amber-200 font-semibold flex items-start gap-2">
              <GitBranch className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                {selectedTrip.diversion_note
                  ? t('live.diversion_notice', {
                      note: selectedTrip.diversion_note,
                      defaultValue: `Route diversion: ${selectedTrip.diversion_note}`,
                    })
                  : t('live.diversion_notice_default', 'This bus is following a temporary diversion. Times are approximate.')}
              </span>
            </div>
          ) : tripDetails.isOffRoute ? (
            <div className="p-2.5 bg-amber-100/70 dark:bg-amber-950/40 border border-amber-500/30 rounded-[12px] text-xs text-[#7A4D00] dark:text-amber-200 font-semibold flex items-start gap-2">
              <GitBranch className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                {t('live.off_route_notice', 'This bus is on a different road than usual. Times are approximate.')}
              </span>
            </div>
          ) : null}

          {/* Delay / Breakdown Notice Banner */}
          {selectedTrip.status === 'breakdown' && (
            <div className="p-2.5 bg-danger/10 border border-danger/30 rounded-[12px] text-xs text-danger font-semibold flex items-start gap-2">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                {selectedTrip.breakdown_note
                  ? t('live.breakdown_notice', {
                      note: selectedTrip.breakdown_note,
                      defaultValue: `Breakdown: ${selectedTrip.breakdown_note}`,
                    })
                  : t('live.breakdown_notice_default', 'This bus has reported a breakdown. Arrival times are delayed.')}
              </span>
            </div>
          )}

          {selectedTrip.status === 'delayed' && (() => {
            const minNum = Number(selectedTrip.delay_minutes)
            const timeNote = Number.isFinite(minNum) && minNum > 0
              ? t('live.about_minutes', { mins: minNum, defaultValue: `about ${minNum} min` })
              : ''
            let formattedNote = ''
            if (selectedTrip.delay_reason && timeNote) {
              formattedNote = `${selectedTrip.delay_reason} (${timeNote})`
            } else {
              formattedNote = selectedTrip.delay_reason || timeNote
            }
            return (
              <div className="p-2.5 bg-amber-100/70 dark:bg-amber-950/40 border border-amber-500/30 rounded-[12px] text-xs text-[#7A4D00] dark:text-amber-200 font-semibold flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  {formattedNote
                    ? t('live.delay_notice', {
                        note: formattedNote,
                        defaultValue: `Delay advisory: ${formattedNote}`,
                      })
                    : t('live.delay_notice_default', 'This bus is currently running behind schedule.')}
                </span>
              </div>
            )
          })()}

          {/* Next stop of the bus + Walk to your boarding stop */}
          <div className="p-3 bg-sky-50 dark:bg-surface-2 rounded-[14px] flex items-center justify-between gap-3 border border-line">
            <div className="min-w-0 flex-1 space-y-0.5">
              <span className="text-[10px] font-bold uppercase tracking-wider text-muted block">
                {t('live.next_stop_of_bus', 'Next stop of the bus')}
              </span>
              <p className="text-xs font-bold text-ink-950 truncate font-heading">
                {localName(tripDetails.nextStop?.stop, i18n.language) || t('live.approaching_stop', 'Approaching stop')}
              </p>

              {/* Walk to your consistent boarding stop OR Turn on location hint */}
              {isLocationDenied ? (
                <button
                  type="button"
                  onClick={() => setShowLocationModal(true)}
                  className="text-[11px] font-bold text-brand hover:underline inline-flex items-center gap-1 cursor-pointer mt-0.5"
                >
                  <MapPinOff className="w-3 h-3" />
                  <span>{t('live.turn_on_location', 'Turn on location')}</span>
                </button>
              ) : tripDetails.walkInfo ? (
                <span className="text-[11px] text-muted font-medium flex items-center gap-1 flex-wrap mt-0.5">
                  <Footprints className="w-3 h-3 text-cobalt-500 shrink-0" />
                  <span>
                    {tripDetails.boardingStop?.id &&
                    tripDetails.nextStop?.stop?.id &&
                    tripDetails.boardingStop.id !== tripDetails.nextStop.stop.id
                      ? t('live.walk_to_named_stop', {
                          stop: localName(tripDetails.boardingStop, i18n.language),
                          min: tripDetails.walkInfo.walkMinutes,
                          dist: formatDistanceLabel(tripDetails.walkInfo.distanceMeters),
                          defaultValue: `Walk to ${localName(tripDetails.boardingStop, i18n.language)}: ${tripDetails.walkInfo.walkMinutes} min (${formatDistanceLabel(tripDetails.walkInfo.distanceMeters)})`,
                        })
                      : tripDetails.walkInfo.isUnder100m
                        ? t('live.walk_to_stop_meters', {
                            meters: tripDetails.walkInfo.distanceMeters,
                            defaultValue: `Walk to this stop: ${tripDetails.walkInfo.distanceMeters} m`,
                          })
                        : t('live.walk_to_stop_min', {
                            min: tripDetails.walkInfo.walkMinutes,
                            defaultValue: `Walk to this stop: ${tripDetails.walkInfo.walkMinutes} min`,
                          })}
                    {tripDetails.walkInfo.isApproximate
                      ? ` (${t('live.approx_short', 'approx')})`
                      : ''}
                  </span>
                </span>
              ) : null}
            </div>

            <div className="text-right shrink-0">
              {selectedTrip.status === 'breakdown' ? (
                <div className="px-2.5 py-1.5 rounded-[12px] bg-danger/15 text-danger font-heading font-extrabold text-xs">
                  {t('live.delayed', 'Delayed')}
                </div>
              ) : tripDetails.reachedTerminus ? (
                <div className="px-2.5 py-1.5 rounded-[12px] bg-sky-100 text-cobalt-500 font-heading font-extrabold text-[11px]">
                  {t('live.reached_terminus', 'Reached terminus')}
                </div>
              ) : (
                <div>
                  <Countdown value={tripDetails.etaMinutes} label={t('live.eta_label', 'ETA')} unit={t('live.min_short', 'min')} />
                  {tripDetails.isApproxEta && (
                    <span className="text-[9px] font-bold uppercase text-[#7A4D00] dark:text-amber-300 block">
                      {t('live.approx_title', 'Approx.')}
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Route progress */}
          <div>
            <div className="flex items-center justify-between text-[10px] font-semibold text-muted mb-1">
              <span>{t('live.origin', 'Origin')}</span>
              <span>
                {t('live.route_completed', {
                  pct: tripDetails.progressPercent,
                  defaultValue: `${tripDetails.progressPercent}% of route completed`,
                })}
              </span>
              <span>{t('live.destination', 'Destination')}</span>
            </div>
            <div className="w-full h-2 bg-sky-100 rounded-full overflow-hidden">
              <motion.div
                className="h-full rounded-full"
                style={{ background: 'var(--gradient-brand)' }}
                initial={{ width: 0 }}
                animate={{ width: `${tripDetails.progressPercent}%` }}
                transition={{ duration: 0.5 }}
              />
            </div>

            {/* Compact Stop Status Strip (Passed greyed + tick, Next highlighted, Upcoming normal) */}
            {tripDetails.stopStatuses?.length > 0 && (
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-2">
                {tripDetails.stopStatuses.map((st, sIdx) => {
                  const isPassed = st.status === 'PASSED'
                  const isNext = st.status === 'NEXT'
                  return (
                    <span
                      key={st.stopId || sIdx}
                      className={`px-2 py-0.5 rounded-pill text-[10px] font-bold shrink-0 inline-flex items-center gap-1 border ${
                        isPassed
                          ? 'bg-surface-2 text-muted/70 border-line/60 line-through'
                          : isNext
                            ? 'bg-amber-500/20 text-[#7A4D00] dark:text-amber-300 border-amber-500/40 font-extrabold'
                            : 'bg-surface text-text border-line'
                      }`}
                    >
                      {isPassed && <Check className="w-2.5 h-2.5 text-success shrink-0" />}
                      <span>{localName(st.stop, i18n.language)}</span>
                    </span>
                  )
                })}
              </div>
            )}
          </div>

          {/* Crowd & Report Action */}
          <div className="flex items-center justify-between pt-2 border-t border-line text-xs">
            <CrowdMeter level={effectiveCrowd} />
            <button
              type="button"
              onClick={() => {
                setCrowdError(null)
                setShowCrowdModal(true)
              }}
              className="text-xs font-bold text-cobalt-500 hover:underline flex items-center gap-1 cursor-pointer"
            >
              <Users className="w-3.5 h-3.5" />
              <span>{t('live.report_crowd', 'Report crowd')}</span>
            </button>
          </div>
        </div>
      ) : null}

      {/* 7. Active Bus List */}
      <div className="space-y-2 pt-1">
        <h3 className="text-xs font-bold uppercase tracking-wider text-muted">
          {t('live.active_buses_count', { count: filteredTrips.length, defaultValue: `Active Buses (${filteredTrips.length})` })}
        </h3>

        {filteredTrips.length === 0 ? (
          <EmptyState
            title={t('live.no_active_buses', 'No active buses for this route')}
            description={t('live.no_active_buses_desc', 'Buses appear automatically when drivers start GPS tracking.')}
          />
        ) : (
          filteredTrips.map((trip) => {
            const isSelected = selectedTrip?.id === trip.id
            const tripDistKm =
              hasValidUserPos && trip.position?.lat != null && trip.position?.lng != null
                ? haversine(Number(userPos.lat), Number(userPos.lng), trip.position.lat, trip.position.lng)
                : null

            const cardCrowd = trip.effective_crowd ?? trip.crowd_level ?? 'unknown'

            return (
              <div
                key={trip.id}
                onClick={() => setSelectedTripId(trip.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    setSelectedTripId(trip.id)
                  }
                }}
                className={`p-3.5 rounded-[20px] border transition-all flex items-center justify-between cursor-pointer active:scale-[0.99] ${
                  isSelected
                    ? 'bg-surface-2 border-brand shadow-soft'
                    : 'bg-surface hover:border-brand border-line shadow-xs'
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="shrink-0 flex items-center gap-1.5">
                    <LiveDot />
                    <RouteBadge code={trip.route?.code} size="sm" />
                  </div>
                  <div className="truncate">
                    <p className="text-xs font-bold text-ink-950 font-heading truncate">
                      {localName(trip.route, i18n.language)}
                    </p>
                    <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                      <span className="text-[10px] text-muted font-mono">
                        {trip.bus?.reg_no || '---'}
                      </span>
                      {trip.status === 'breakdown' && (
                        <span className="text-[9.5px] font-bold text-danger bg-danger/10 px-1.5 py-0.2 rounded-full">
                          {t('live.breakdown', 'Breakdown')}
                        </span>
                      )}
                      {trip.status === 'diversion' && (
                        <span className="text-[9.5px] font-bold text-[#7A4D00] dark:text-amber-300 bg-amber-100 dark:bg-amber-950/60 px-1.5 py-0.2 rounded-full">
                          {t('live.diversion', 'Diversion')}
                        </span>
                      )}
                      {trip.is_off_route && trip.status !== 'diversion' && (
                        <span className="text-[9.5px] font-bold text-[#7A4D00] dark:text-amber-300 bg-amber-100 dark:bg-amber-950/60 px-1.5 py-0.2 rounded-full">
                          {t('live.off_route', 'Off route')}
                        </span>
                      )}
                      {trip.status === 'delayed' && (
                        <span className="text-[9.5px] font-bold text-[#7A4D00] dark:text-amber-300 bg-amber-100 dark:bg-amber-950/60 px-1.5 py-0.2 rounded-full">
                          {t('live.delayed', 'Delayed')}
                        </span>
                      )}
                      {tripDistKm !== null && Number.isFinite(tripDistKm) && (
                        <span className="text-[10px] text-cobalt-500 font-bold flex items-center gap-0.5">
                          <Navigation className="w-2.5 h-2.5" />
                          <span>
                            {tripDistKm < 1
                              ? `${Math.round(tripDistKm * 1000)}m`
                              : `${tripDistKm.toFixed(1)}km`}{' '}
                            {t('live.away_label', 'away')}
                          </span>
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2.5 shrink-0">
                  <CrowdMeter level={cardCrowd} />
                  <ChevronRight className="w-4 h-4 text-muted" />
                </div>
              </div>
            )
          })
        )}
      </div>

      {/* Location Permission Modal when tapping "Turn on location" */}
      <LocationPermissionModal
        isOpen={showLocationModal}
        onClose={() => setShowLocationModal(false)}
        onPermissionGranted={() => startLocation()}
      />

      {/* Crowd Reporting Modal */}
      <AnimatePresence>
        {showCrowdModal && (
          <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4 bg-ink-950/40 backdrop-blur-xs">
            <motion.div
              initial={{ opacity: 0, y: 50 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 50 }}
              className="w-full max-w-sm bg-surface rounded-[28px] p-5 border border-line shadow-float space-y-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-extrabold text-ink-950 font-heading">
                  {t('live.report_crowd_title', 'Report Crowd Level')}
                </h3>
                <button
                  type="button"
                  onClick={() => setShowCrowdModal(false)}
                  className="p-1 text-muted hover:text-ink-950"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {crowdError === 'login_required' ? (
                <div className="space-y-3 text-center py-2">
                  <p className="text-xs text-muted">
                    {t('live.crowd_login_prompt', 'Please log in to report crowd levels and help your community.')}
                  </p>
                  <Link
                    to="/login"
                    className="inline-flex items-center justify-center gap-1.5 w-full h-11 text-white text-xs font-bold rounded-full shadow-soft"
                    style={{ background: 'var(--gradient-brand)' }}
                  >
                    <LogIn className="w-4 h-4" />
                    <span>{t('auth.login', 'Log in')}</span>
                  </Link>
                </div>
              ) : crowdError === 'rate_limited' ? (
                <div className="p-3 bg-amber-100 dark:bg-amber-950/50 rounded-[14px] text-xs text-[#7A4D00] dark:text-amber-200 font-medium">
                  {t('live.crowd_rate_limited', 'You already reported recently for this trip. Thank you!')}
                </div>
              ) : (
                <>
                  {crowdError === 'failed' && (
                    <div className="p-2.5 bg-danger/10 rounded-[12px] text-xs text-danger font-semibold">
                      {t('toast.network_error', 'Network error. Please try again.')}
                    </div>
                  )}
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      disabled={crowdReporting}
                      onClick={() => handleReportCrowd('empty')}
                      className="p-3 bg-sky-50 dark:bg-surface-2 hover:bg-sky-100 border border-line rounded-[16px] text-center transition flex flex-col items-center gap-1.5 active:scale-95 cursor-pointer"
                    >
                      <span className="text-xl">💺</span>
                      <span className="text-xs font-bold text-ink-950">{t('crowd.empty', 'Seats free')}</span>
                    </button>

                    <button
                      type="button"
                      disabled={crowdReporting}
                      onClick={() => handleReportCrowd('moderate')}
                      className="p-3 bg-amber-100/70 dark:bg-amber-950/40 hover:bg-amber-100 border border-amber-500/30 rounded-[16px] text-center transition flex flex-col items-center gap-1.5 active:scale-95 cursor-pointer"
                    >
                      <span className="text-xl">🚶</span>
                      <span className="text-xs font-bold text-[#7A4D00] dark:text-amber-200">{t('crowd.moderate', 'Filling up')}</span>
                    </button>

                    <button
                      type="button"
                      disabled={crowdReporting}
                      onClick={() => handleReportCrowd('full')}
                      className="p-3 bg-danger/10 hover:bg-danger/20 border border-danger/30 rounded-[16px] text-center transition flex flex-col items-center gap-1.5 active:scale-95 cursor-pointer"
                    >
                      <span className="text-xl">👥</span>
                      <span className="text-xs font-bold text-danger">{t('crowd.full', 'Packed')}</span>
                    </button>
                  </div>
                </>
              )}
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  )
}
