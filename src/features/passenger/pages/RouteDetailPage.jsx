import { useState, useEffect, useMemo } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { motion, LayoutGroup } from 'framer-motion'
import { ArrowLeft, Clock, Calendar, Check } from 'lucide-react'
import { useDataStore } from '@/store/dataStore'
import { useMapStore } from '@/store/mapStore'
import { useLiveStore } from '@/store/liveStore'
import { localName } from '@/lib/formatters'
import { getRoutePathSync, getRoutePath } from '@/lib/roadRouting'
import { snapStopsToPath } from '@/lib/geo'
import { useAuthStore } from '@/store/authStore'
import { supabase } from '@/lib/supabase'
import RouteBadge from '@/components/ui/RouteBadge'
import MapCard from '@/components/map/MapCard'
import Skeleton from '@/components/ui/Skeleton'
import SegmentedControl from '@/components/ui/SegmentedControl'

export default function RouteDetailPage() {
  const { id } = useParams()
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { routes, routeStops, stops, schedules, loading: storeLoading, initData } = useDataStore()
  const { setRoute, setMarkers, fitBounds, clearMap } = useMapStore()
  const { trips, trackerByTrip, selectedTripId, setSelectedTripId } = useLiveStore()
  const { profile } = useAuthStore()
  const isAdmin = profile?.role === 'admin'

  const routeLiveTrips = useMemo(
    () => trips.filter((tr) => tr.route_id === id && tr.position?.lat != null && tr.position?.lng != null),
    [trips, id]
  )

  const activeLiveTrip = useMemo(() => {
    if (selectedTripId) {
      const m = routeLiveTrips.find((tr) => tr.id === selectedTripId)
      if (m) return m
    }
    return routeLiveTrips[0] || null
  }, [routeLiveTrips, selectedTripId])

  const liveStopStatusMap = useMemo(() => {
    const map = {}
    const trState = activeLiveTrip?.trackerState || trackerByTrip?.[activeLiveTrip?.id]
    if (trState?.stopStatuses) {
      for (const s of trState.stopStatuses) {
        if (s.stopId) map[s.stopId] = s.status
      }
    }
    return map
  }, [activeLiveTrip, trackerByTrip])

  const [dayType, setDayType] = useState('weekday') // 'weekday' | 'weekend'

  useEffect(() => {
    if (stops.length === 0 && !storeLoading) {
      initData()
    }
  }, [stops.length, storeLoading, initData])

  const route = routes.find((r) => r.id === id)

  const orderedStops = useMemo(() => {
    const list = routeStops.filter((rs) => rs.route_id === id).sort((a, b) => a.seq - b.seq)
    let cumulativeMin = 0
    let cumulativeKm = 0

    return list.map((rs) => {
      const stopObj = stops.find((s) => s.id === rs.stop_id) || { id: rs.stop_id, name_en: 'Stop' }
      cumulativeMin += Number(rs.min_from_prev || 0)
      cumulativeKm += Number(rs.dist_km || 0)

      return {
        ...rs,
        stop: stopObj,
        cumulativeMin,
        cumulativeKm: Math.round(cumulativeKm * 10) / 10,
      }
    })
  }, [routeStops, stops, id])

  const schedule = schedules.find((s) => s.route_id === id && s.day_type === dayType)

  useEffect(() => {
    if (orderedStops.length < 2) return

    let cancelled = false

    const applyPath = (pathCoords, isApprox) => {
      const snappedStops = snapStopsToPath(orderedStops, pathCoords)
      const markers = snappedStops.map((item, idx) => ({
        id: item.stop.id,
        lat: Number.isFinite(item.snappedLat) ? item.snappedLat : item.stop.lat,
        lng: Number.isFinite(item.snappedLng) ? item.snappedLng : item.stop.lng,
        type: idx === 0 ? 'pinA' : idx === orderedStops.length - 1 ? 'pinB' : 'stop',
        label: item.stop.name_en,
      }))
      setMarkers(markers)
      setRoute(pathCoords, '#0040FF', isApprox)
      fitBounds(pathCoords)
    }

    const sync = getRoutePathSync(route, orderedStops)
    applyPath(sync.polyline, sync.isApproximate)

    if (sync.isApproximate) {
      const persistFn = isAdmin
        ? async (rId, geojson) => {
            await supabase.from('routes').update({ geometry: geojson }).eq('id', rId)
          }
        : null

      getRoutePath(route, orderedStops, {
        isAdmin,
        persistRouteGeometry: persistFn,
      }).then((res) => {
        if (!cancelled && res?.polyline?.length >= 2 && !res.isApproximate) {
          applyPath(res.polyline, false)
        }
      })
    }

    return () => {
      cancelled = true
      setSelectedTripId(null)
      clearMap()
    }
  }, [orderedStops, route, isAdmin, setRoute, setMarkers, fitBounds, clearMap, setSelectedTripId])

  if (!route && (storeLoading || stops.length === 0)) {
    return (
      <div className="space-y-4 pt-1 pb-6">
        <Skeleton height="36px" width="160px" />
        <Skeleton height="240px" />
        <Skeleton height="100px" />
      </div>
    )
  }

  if (!route) {
    return (
      <div className="p-8 text-center text-xs text-muted">
        Route not found
      </div>
    )
  }

  return (
    <div className="space-y-3.5 pb-6">
      {/* 1. Coloured Header with Badge */}
      <div
        className="rounded-[20px] p-4 on-brand shadow-soft flex items-center justify-between"
        style={{ background: 'var(--gradient-brand)', color: 'var(--on-brand)' }}
      >
        <button
          type="button"
          onClick={() => navigate('/routes')}
          className="w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center transition active:scale-95 shrink-0 cursor-pointer"
          style={{ color: 'var(--on-brand)' }}
          title="Back to routes"
        >
          <ArrowLeft className="w-4 h-4" style={{ color: 'var(--on-brand)' }} />
        </button>

        <div className="text-center min-w-0 px-2 flex-1">
          <h2 className="font-heading font-extrabold text-base truncate" style={{ color: 'var(--on-brand)' }}>
            {localName(route, i18n.language)}
          </h2>
          <span className="text-[11px] block mt-0.5" style={{ color: 'rgba(255, 255, 255, 0.85)' }}>
            {orderedStops.length} stops &bull; {route.two_way ? 'Two-way service' : 'One-way service'}
          </span>
        </div>

        <RouteBadge code={route.code} size="md" />
      </div>

      {/* 2. Small Map Card (Height 240px on Route Detail per Section 3) */}
      {routeLiveTrips.length > 0 && (
        <div className="flex items-center justify-between px-3.5 py-2 rounded-[14px] bg-surface border border-line text-xs">
          <span className="font-bold text-text">
            {routeLiveTrips.length} {t('live.active_buses_on_route', 'live bus on this route')}
          </span>
          <button
            type="button"
            onClick={() => setSelectedTripId(selectedTripId === routeLiveTrips[0].id ? null : routeLiveTrips[0].id)}
            className="font-bold text-brand hover:underline cursor-pointer"
          >
            {selectedTripId === routeLiveTrips[0].id
              ? t('live.clear_highlight', 'Clear highlight')
              : t('live.highlight_live_bus', 'Highlight progress')}
          </button>
        </div>
      )}
      <MapCard height={240} routeIdFilter={id} allowTripHighlight={true} title={localName(route, i18n.language)} />

      {/* 3. Weekday / Weekend Segmented Pill */}
      <SegmentedControl
        options={[
          { key: 'weekday', label: t('passenger.weekday') || 'Weekday', icon: Calendar },
          { key: 'weekend', label: t('passenger.weekend') || 'Weekend', icon: Calendar },
        ]}
        value={dayType}
        onChange={setDayType}
        ariaLabel="Schedule day type"
      />

      {/* 4. Schedule Summary Stat Row */}
      <div className="grid grid-cols-3 gap-2 p-3.5 bg-surface rounded-[20px] border border-line shadow-soft text-center text-xs">
        <div>
          <span className="text-[10px] font-bold text-muted uppercase block">
            {t('passenger.first_bus') || 'First Bus'}
          </span>
          <span className="font-extrabold text-text font-mono text-sm block mt-0.5">
            {schedule?.first_bus ? schedule.first_bus.slice(0, 5) : '06:00'}
          </span>
        </div>
        <div>
          <span className="text-[10px] font-bold text-muted uppercase block">
            {t('passenger.last_bus') || 'Last Bus'}
          </span>
          <span className="font-extrabold text-text font-mono text-sm block mt-0.5">
            {schedule?.last_bus ? schedule.last_bus.slice(0, 5) : '21:30'}
          </span>
        </div>
        <div>
          <span className="text-[10px] font-bold text-muted uppercase block">
            Headway
          </span>
          <span className="font-extrabold text-brand font-mono text-sm block mt-0.5">
            {schedule?.headway_min ? `${schedule.headway_min}m` : '15m'}
          </span>
        </div>
      </div>

      {/* 5. Stop Timeline on the Road Rail */}
      <div className="p-4 bg-surface rounded-[20px] border border-line shadow-soft space-y-3">
        <h3 className="text-xs font-bold uppercase tracking-wider text-muted mb-2">
          Route Timeline ({orderedStops.length} stops)
        </h3>

        <div className="relative pl-6 space-y-4">
          {/* Vertical signature road rail */}
          <div
            className="absolute left-2.5 top-2 bottom-2 w-1.5 bg-sky-100 rounded-full"
            style={{
              backgroundImage: 'repeating-linear-gradient(180deg, var(--cobalt-500) 0px, var(--cobalt-500) 4px, transparent 4px, transparent 8px)'
            }}
          />

          {orderedStops.map((item, idx) => {
            const isFirst = idx === 0
            const isLast = idx === orderedStops.length - 1
            const liveStatus = liveStopStatusMap[item.stop.id] || null
            const isPassed = liveStatus === 'PASSED'
            const isNext = liveStatus === 'NEXT'

            return (
              <div
                key={item.id}
                className={`relative flex items-start gap-3 transition ${
                  isPassed ? 'opacity-55' : ''
                } ${isNext ? 'bg-cobalt-50/60 dark:bg-cobalt-950/30 -mx-2 px-2 py-1.5 rounded-[12px] border border-cobalt-500/30' : ''}`}
              >
                {/* Timeline node */}
                <div className="absolute -left-6 top-0.5 flex items-center justify-center">
                  {isPassed ? (
                    <div className="w-5 h-5 rounded-full bg-success/20 text-success border border-success/40 flex items-center justify-center shadow-xs">
                      <Check className="w-3 h-3 stroke-[3]" />
                    </div>
                  ) : isNext ? (
                    <div className="w-5 h-5 rounded-full bg-amber-500 text-navy-900 border-2 border-navy-900 flex items-center justify-center text-[10px] font-extrabold shadow-xs">
                      •
                    </div>
                  ) : isFirst ? (
                    <div className="w-5 h-5 rounded-full bg-cobalt-500 text-white flex items-center justify-center text-[10px] font-bold shadow-xs">
                      A
                    </div>
                  ) : isLast ? (
                    <div className="w-5 h-5 rounded-full bg-amber-500 text-navy-900 flex items-center justify-center text-[10px] font-bold shadow-xs">
                      B
                    </div>
                  ) : (
                    <div className="w-3.5 h-3.5 rounded-full bg-white border-2 border-cobalt-500 shadow-xs" />
                  )}
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        onClick={() => navigate(`/stops/${item.stop.id}`)}
                        className={`text-xs font-bold cursor-pointer truncate font-heading ${
                          isPassed ? 'line-through text-muted' : isNext ? 'text-brand font-extrabold' : 'text-ink-950 hover:text-cobalt-500'
                        }`}
                      >
                        {localName(item.stop, i18n.language)}
                      </span>
                      {isNext && (
                        <span className="text-[9px] font-extrabold uppercase px-1.5 py-0.2 rounded-full bg-amber-500 text-navy-900 shrink-0">
                          {t('live.next_short', 'Next')}
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] text-muted font-mono shrink-0 ml-2">
                      +{item.cumulativeMin}m
                    </span>
                  </div>
                  <span className="text-[10px] text-muted block mt-0.5">
                    {item.cumulativeKm} km from start
                  </span>
                </div>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}
