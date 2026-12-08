import { useMemo } from 'react'
import { CheckCircle2, AlertTriangle, ShieldAlert } from 'lucide-react'
import { computeWalkTime, haversine } from '@/lib/geo'
import { calculateBusEta } from '@/lib/eta'
import { localName } from '@/lib/formatters'
import { useLiveStore } from '@/store/liveStore'
import { useTranslation } from 'react-i18next'

/**
 * UserBusComparison — leave-now comparison panel comparing walking time
 * to the passenger's chosen boarding stop (at 4.8 km/h rounded up)
 * with the bus ETA to that same stop.
 */
export default function UserBusComparison({
  userPos,
  selectedTrip,
  stops = [],
  routeStops = [],
  schedules = [],
  boardingStopId = null,
}) {
  const { t, i18n } = useTranslation()
  const { positionsByTrip, speedsByTrip } = useLiveStore()

  const comparison = useMemo(() => {
    const uLat = Number(userPos?.lat)
    const uLng = Number(userPos?.lng)
    const bLat = Number(selectedTrip?.position?.lat)
    const bLng = Number(selectedTrip?.position?.lng)

    if (![uLat, uLng, bLat, bLng].every(Number.isFinite)) {
      return null
    }

    const distToBusKm = haversine(uLat, uLng, bLat, bLng)
    const distToBusStr =
      distToBusKm < 1
        ? `${Math.round(distToBusKm * 1000)}m`
        : `${distToBusKm.toFixed(1)}km`

    const tripRouteStops = routeStops
      .filter((rs) => rs.route_id === selectedTrip.route_id)
      .map((rs) => ({
        ...rs,
        stop: stops.find((s) => s.id === rs.stop_id) || { id: rs.stop_id },
      }))

    if (tripRouteStops.length === 0) {
      return null
    }

    // Prefer passenger's chosen boarding stop if it is on this route; otherwise nearest stop on route
    let targetStop = null
    if (boardingStopId) {
      const chosen = tripRouteStops.find(
        (rs) => (rs.stop?.id || rs.stop_id) === boardingStopId
      )
      if (chosen?.stop?.lat != null && chosen?.stop?.lng != null) {
        targetStop = chosen.stop
      }
    }

    if (!targetStop) {
      let minWalkDistKm = Infinity
      for (const rs of tripRouteStops) {
        const s = rs.stop
        if (s?.lat != null && s?.lng != null) {
          const d = haversine(uLat, uLng, s.lat, s.lng)
          if (d < minWalkDistKm) {
            minWalkDistKm = d
            targetStop = s
          }
        }
      }
    }

    if (!targetStop) return null

    const walkInfo = computeWalkTime({ lat: uLat, lng: uLng }, { lat: targetStop.lat, lng: targetStop.lng })
    if (!walkInfo) return null

    const etaData = calculateBusEta({
      busPosition: { lat: bLat, lng: bLng, speed_kmh: selectedTrip.position.speed_kmh },
      routeStops: tripRouteStops,
      direction: selectedTrip.direction || 0,
      targetStopId: targetStop.id,
      positionHistory: positionsByTrip[selectedTrip.id] || [],
      speedHistory: speedsByTrip[selectedTrip.id] || [],
      routeGeometry: selectedTrip.route?.geometry,
      status: selectedTrip.status,
    })

    const busEtaMin = etaData.etaMinutes
    const sched = schedules.find((s) => s.route_id === selectedTrip.route_id)
    const headway = sched?.headway_min || 15
    const stopLabel = localName(targetStop, i18n.language)

    let verdictType = 'success'
    let verdictText = ''

    if (selectedTrip.status === 'breakdown') {
      verdictType = 'breakdown'
      verdictText = t('live.breakdown_banner', {
        stop: stopLabel,
        defaultValue: `Bus has a breakdown. Updates delayed for ${stopLabel}.`,
      })
    } else if (etaData.hasPassed || busEtaMin === null) {
      verdictType = 'warning'
      verdictText = t('live.bus_passed_banner', {
        stop: stopLabel,
        headway,
        defaultValue: `Bus has passed ${stopLabel}. Next in ${headway} min`,
      })
    } else if (walkInfo.walkMinutes > busEtaMin) {
      verdictType = 'warning'
      verdictText = t('live.miss_bus_banner', {
        walk: walkInfo.walkMinutes,
        eta: busEtaMin,
        defaultValue: `You will miss this bus (${walkInfo.walkMinutes} min walk vs ${busEtaMin} min ETA)`,
      })
    } else {
      verdictType = 'success'
      verdictText = t('live.leave_now_banner', {
        walk: walkInfo.walkMinutes,
        eta: busEtaMin,
        defaultValue: `Leave now - ${walkInfo.walkMinutes} min walk, bus in ${busEtaMin} min`,
      })
    }

    return {
      distToBusStr,
      targetStopName: stopLabel,
      walkMinutes: walkInfo.walkMinutes,
      busEtaMin,
      isBreakdown: selectedTrip.status === 'breakdown',
      verdictType,
      verdictText,
    }
  }, [userPos, selectedTrip, stops, routeStops, schedules, boardingStopId, positionsByTrip, speedsByTrip, i18n.language, t])

  if (!comparison) return null

  return (
    <div
      className="rounded-[20px] p-4 on-brand shadow-soft space-y-3"
      style={{ background: 'var(--gradient-brand)', color: 'var(--on-brand)' }}
    >
      {/* Big Verdict Line */}
      <div className="flex items-start gap-2.5">
        {comparison.verdictType === 'breakdown' ? (
          <div className="w-7 h-7 rounded-full bg-danger flex items-center justify-center shrink-0" style={{ backgroundColor: '#C92A2A', color: '#FFFFFF' }}>
            <ShieldAlert className="w-4 h-4" style={{ color: '#FFFFFF' }} />
          </div>
        ) : comparison.verdictType === 'warning' ? (
          <div className="w-7 h-7 rounded-full bg-amber-500 on-amber flex items-center justify-center shrink-0">
            <AlertTriangle className="w-4 h-4" style={{ color: 'var(--on-amber)' }} />
          </div>
        ) : (
          <div className="w-7 h-7 rounded-full bg-white flex items-center justify-center shrink-0" style={{ backgroundColor: '#FFFFFF', color: '#0040FF' }}>
            <CheckCircle2 className="w-4 h-4" style={{ color: '#0040FF' }} />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <h4 className="font-heading font-extrabold text-sm md:text-base leading-tight" style={{ color: 'var(--on-brand)' }}>
            {comparison.verdictText}
          </h4>
          {comparison.targetStopName && (
            <span className="text-[11px] block mt-0.5" style={{ color: 'rgba(255, 255, 255, 0.85)' }}>
              {t('live.boarding_stop_label', 'Boarding stop')}: {comparison.targetStopName}
            </span>
          )}
        </div>
      </div>

      {/* 3 Metric Numbers Row */}
      <div className="grid grid-cols-3 gap-2 pt-1 border-t" style={{ borderColor: 'rgba(255, 255, 255, 0.2)' }}>
        <div className="rounded-[14px] p-2.5 text-center" style={{ backgroundColor: 'rgba(255, 255, 255, 0.12)' }}>
          <span className="text-[10px] uppercase font-bold block" style={{ color: 'rgba(255, 255, 255, 0.85)' }}>
            {t('live.to_bus', 'To Bus')}
          </span>
          <span className="font-heading font-extrabold text-base" style={{ color: 'var(--on-brand)' }}>
            {comparison.distToBusStr}
          </span>
        </div>

        <div className="rounded-[14px] p-2.5 text-center" style={{ backgroundColor: 'rgba(255, 255, 255, 0.12)' }}>
          <span className="text-[10px] uppercase font-bold block" style={{ color: 'rgba(255, 255, 255, 0.85)' }}>
            {t('live.walk_label', 'Walk')}
          </span>
          <span className="font-heading font-extrabold text-base" style={{ color: 'var(--on-brand)' }}>
            {comparison.walkMinutes} {t('live.min_short', 'min')}
          </span>
        </div>

        <div className="rounded-[14px] p-2.5 text-center" style={{ backgroundColor: 'rgba(255, 255, 255, 0.12)' }}>
          <span className="text-[10px] uppercase font-bold block" style={{ color: 'rgba(255, 255, 255, 0.85)' }}>
            {t('live.bus_eta_label', 'Bus ETA')}
          </span>
          <span className="font-heading font-extrabold text-base" style={{ color: 'var(--amber)' }}>
            {comparison.isBreakdown
              ? t('live.delayed_short', 'Delayed')
              : comparison.busEtaMin != null
                ? `${comparison.busEtaMin} ${t('live.min_short', 'min')}`
                : '--'}
          </span>
        </div>
      </div>
    </div>
  )
}
