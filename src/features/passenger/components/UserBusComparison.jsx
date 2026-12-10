import { CheckCircle2, AlertTriangle, ShieldAlert, GitBranch } from 'lucide-react'
import { localName } from '@/lib/formatters'
import { useBoardingComparison, formatDistanceLabel } from '@/hooks/useBoardingComparison'
import { useTranslation } from 'react-i18next'

/**
 * UserBusComparison — leave-now comparison panel comparing walking distance/time
 * to the passenger's boarding stop ("Your stop") with bus ETA along the road path
 * (or off-route OSRM estimate when deviated) to that exact same stop.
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

  const comparison = useBoardingComparison({
    userPos,
    selectedTrip,
    stops,
    routeStops,
    schedules,
    boardingStopId,
  })

  const uLat = Number(userPos?.lat)
  const uLng = Number(userPos?.lng)
  if (![uLat, uLng].every(Number.isFinite) || !comparison || !comparison.walkInfo) {
    return null
  }

  const {
    boardingStop,
    boardingStopEta,
    aheadCatchableStop,
    nearestRouteStop,
    noStopAheadNearUser,
    updatedSecondsAgo,
    walkInfo,
    distToStopStr,
    nextBusMinutes,
    reachedTerminus,
    isOffRoute,
  } = comparison

  const stopLabel = localName(boardingStop, i18n.language)
  const walkMinutes = walkInfo.walkMinutes
  const busEtaMin = boardingStopEta?.etaMinutes
  const hasPassed = Boolean(boardingStopEta?.hasPassed)
  const isBreakdown = selectedTrip?.status === 'breakdown'
  const isDiversion = selectedTrip?.status === 'diversion'
  const isApproxEta = Boolean(boardingStopEta?.isApproxEta || isOffRoute)
  const isFarStop = walkMinutes > 25

  let verdictType = 'success'
  let verdictText = ''
  let subVerdictText = ''

  if (isBreakdown) {
    verdictType = 'breakdown'
    verdictText = t('live.breakdown_banner', {
      stop: stopLabel,
      defaultValue: `Bus breakdown reported - check another bus for ${stopLabel}`,
    })
  } else if (reachedTerminus) {
    verdictType = 'warning'
    verdictText = t('live.reached_terminus', 'Reached terminus')
    subVerdictText = t('live.next_bus_in', {
      mins: nextBusMinutes,
      defaultValue: `Next bus in ~${nextBusMinutes} min`,
    })
  } else if (hasPassed) {
    verdictType = 'warning'
    verdictText = t('live.bus_passed_stop', {
      stop: stopLabel,
      defaultValue: `This bus has already passed ${stopLabel}`,
    })
    if (aheadCatchableStop) {
      subVerdictText = t('live.catch_at_stop', {
        stop: localName(aheadCatchableStop.stop, i18n.language),
        walk: aheadCatchableStop.walkMinutes,
        eta: aheadCatchableStop.busEtaMinutes,
        defaultValue: `Catch it at ${localName(aheadCatchableStop.stop, i18n.language)}: ${aheadCatchableStop.walkMinutes} min walk, bus in ${aheadCatchableStop.busEtaMinutes} min`,
      })
    } else {
      subVerdictText = t('live.next_bus_in', {
        mins: nextBusMinutes,
        defaultValue: `Next bus in ~${nextBusMinutes} min`,
      })
    }
  } else if (noStopAheadNearUser) {
    verdictType = 'warning'
    verdictText = t('live.no_stop_near_you', 'No stop ahead of this bus is near you')
    subVerdictText = t('live.next_bus_in', {
      mins: nextBusMinutes,
      defaultValue: `Next bus in ~${nextBusMinutes} min`,
    })
  } else if (isFarStop) {
    verdictType = 'warning'
    verdictText = t('live.stop_far_title', 'This stop is far from you')
    if (aheadCatchableStop) {
      subVerdictText = t('live.catch_at_stop', {
        stop: localName(aheadCatchableStop.stop, i18n.language),
        walk: aheadCatchableStop.walkMinutes,
        eta: aheadCatchableStop.busEtaMinutes,
        defaultValue: `Catch it at ${localName(aheadCatchableStop.stop, i18n.language)}: ${aheadCatchableStop.walkMinutes} min walk, bus in ${aheadCatchableStop.busEtaMinutes} min`,
      })
    } else if (nearestRouteStop && nearestRouteStop.stop?.id !== boardingStop?.id) {
      subVerdictText = t('live.nearest_stop_suggestion', {
        stop: localName(nearestRouteStop.stop, i18n.language),
        dist: formatDistanceLabel(nearestRouteStop.distanceMeters),
        defaultValue: `Try ${localName(nearestRouteStop.stop, i18n.language)} (${formatDistanceLabel(nearestRouteStop.distanceMeters)} away)`,
      })
    } else {
      subVerdictText = t('live.next_bus_in', {
        mins: nextBusMinutes,
        defaultValue: `Next bus in ~${nextBusMinutes} min`,
      })
    }
  } else if (busEtaMin === null) {
    verdictType = 'warning'
    verdictText = t('live.bus_passed_stop', {
      stop: stopLabel,
      defaultValue: `This bus has already passed ${stopLabel}`,
    })
    subVerdictText = t('live.next_bus_in', {
      mins: nextBusMinutes,
      defaultValue: `Next bus in ~${nextBusMinutes} min`,
    })
  } else if (walkMinutes > busEtaMin) {
    verdictType = 'warning'
    verdictText = t('live.miss_bus_banner', {
      walk: walkMinutes,
      eta: busEtaMin,
      defaultValue: `You will miss this bus (${walkMinutes} min walk vs ${busEtaMin} min ETA)`,
    })
    if (aheadCatchableStop) {
      subVerdictText = t('live.catch_at_stop', {
        stop: localName(aheadCatchableStop.stop, i18n.language),
        walk: aheadCatchableStop.walkMinutes,
        eta: aheadCatchableStop.busEtaMinutes,
        defaultValue: `Catch it at ${localName(aheadCatchableStop.stop, i18n.language)}: ${aheadCatchableStop.walkMinutes} min walk, bus in ${aheadCatchableStop.busEtaMinutes} min`,
      })
    }
  } else if (busEtaMin - walkMinutes <= 1) {
    verdictType = 'warning'
    verdictText = t('live.hurry_banner', {
      walk: walkMinutes,
      eta: busEtaMin,
      defaultValue: `Hurry! ${walkMinutes} min walk, bus in ${busEtaMin} min`,
    })
  } else if (busEtaMin - walkMinutes <= 5) {
    verdictType = 'success'
    verdictText = t('live.leave_now_banner', {
      walk: walkMinutes,
      eta: busEtaMin,
      defaultValue: `Leave now - ${walkMinutes} min walk, bus in ${busEtaMin} min`,
    })
  } else {
    verdictType = 'success'
    verdictText = t('live.wait_banner', {
      walk: walkMinutes,
      eta: busEtaMin,
      defaultValue: `Wait - ${walkMinutes} min walk, bus in ${busEtaMin} min`,
    })
  }

  return (
    <div
      className="rounded-[20px] p-4 on-brand shadow-soft space-y-3 overflow-hidden"
      style={{ background: 'var(--gradient-brand)', color: 'var(--on-brand)' }}
    >
      {/* Big Verdict Line */}
      <div className="flex items-start gap-2.5">
        {verdictType === 'breakdown' ? (
          <div className="w-7 h-7 rounded-full bg-danger flex items-center justify-center shrink-0" style={{ backgroundColor: '#C92A2A', color: '#FFFFFF' }}>
            <ShieldAlert className="w-4 h-4" style={{ color: '#FFFFFF' }} />
          </div>
        ) : isDiversion || isOffRoute ? (
          <div className="w-7 h-7 rounded-full bg-amber-500 on-amber flex items-center justify-center shrink-0">
            <GitBranch className="w-4 h-4" style={{ color: 'var(--on-amber)' }} />
          </div>
        ) : verdictType === 'warning' ? (
          <div className="w-7 h-7 rounded-full bg-amber-500 on-amber flex items-center justify-center shrink-0">
            <AlertTriangle className="w-4 h-4" style={{ color: 'var(--on-amber)' }} />
          </div>
        ) : (
          <div className="w-7 h-7 rounded-full bg-white flex items-center justify-center shrink-0" style={{ backgroundColor: '#FFFFFF', color: '#0040FF' }}>
            <CheckCircle2 className="w-4 h-4" style={{ color: '#0040FF' }} />
          </div>
        )}
        <div className="min-w-0 flex-1">
          <h4 className="font-heading font-extrabold text-sm md:text-base leading-tight break-words" style={{ color: 'var(--on-brand)' }}>
            {verdictText}
          </h4>
          {subVerdictText && (
            <span className="text-[11px] font-bold block mt-0.5 leading-snug" style={{ color: 'var(--amber)' }}>
              {subVerdictText}
            </span>
          )}
          {(stopLabel || updatedSecondsAgo != null) && (
            <div className="flex items-center justify-between gap-2 mt-0.5 text-[11px]" style={{ color: 'rgba(255, 255, 255, 0.88)' }}>
              {stopLabel && (
                <span className="truncate">
                  {t('live.your_stop', 'Your stop')}: {stopLabel}
                </span>
              )}
              {updatedSecondsAgo != null && (
                <span className="shrink-0 font-semibold" style={{ color: 'rgba(255, 255, 255, 0.85)' }}>
                  {t('live.updated_seconds_ago', {
                    secs: updatedSecondsAgo,
                    defaultValue: `Updated ${updatedSecondsAgo}s ago`,
                  })}
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 3 Metric Numbers Row: To Stop | Walk | Bus ETA */}
      <div className="grid grid-cols-3 gap-2 pt-1 border-t" style={{ borderColor: 'rgba(255, 255, 255, 0.2)' }}>
        <div className="rounded-[14px] p-2 sm:p-2.5 text-center min-w-0" style={{ backgroundColor: 'rgba(255, 255, 255, 0.12)' }}>
          <span className="text-[10px] uppercase font-bold block truncate" style={{ color: 'rgba(255, 255, 255, 0.85)' }}>
            {t('live.to_stop', 'To stop')}
          </span>
          <span className="font-heading font-extrabold text-sm sm:text-base tabular-nums block leading-tight mt-0.5" style={{ color: 'var(--on-brand)' }}>
            {distToStopStr}
          </span>
          {walkInfo.isApproximate && (
            <span className="text-[9px] font-semibold uppercase tracking-wide block leading-none mt-0.5" style={{ color: 'rgba(255, 255, 255, 0.78)' }}>
              {t('live.approx_short', 'approx')}
            </span>
          )}
        </div>

        <div className="rounded-[14px] p-2 sm:p-2.5 text-center min-w-0" style={{ backgroundColor: 'rgba(255, 255, 255, 0.12)' }}>
          <span className="text-[10px] uppercase font-bold block truncate" style={{ color: 'rgba(255, 255, 255, 0.85)' }}>
            {t('live.walk_label', 'Walk')}
          </span>
          <span className="font-heading font-extrabold text-sm sm:text-base tabular-nums block leading-tight mt-0.5" style={{ color: 'var(--on-brand)' }}>
            {walkMinutes} {t('live.min_short', 'min')}
          </span>
          {walkInfo.isApproximate && (
            <span className="text-[9px] font-semibold uppercase tracking-wide block leading-none mt-0.5" style={{ color: 'rgba(255, 255, 255, 0.78)' }}>
              {t('live.approx_short', 'approx')}
            </span>
          )}
        </div>

        <div className="rounded-[14px] p-2 sm:p-2.5 text-center min-w-0" style={{ backgroundColor: 'rgba(255, 255, 255, 0.12)' }}>
          <span className="text-[10px] uppercase font-bold block truncate" style={{ color: 'rgba(255, 255, 255, 0.85)' }}>
            {t('live.bus_eta_label', 'Bus ETA')}
          </span>
          <span className="font-heading font-extrabold text-sm sm:text-base tabular-nums block leading-tight mt-0.5" style={{ color: 'var(--amber)' }}>
            {isBreakdown
              ? t('live.delayed_short', 'Delayed')
              : reachedTerminus
                ? '--'
                : hasPassed
                  ? t('live.passed_short', 'Passed')
                  : busEtaMin != null
                    ? `${busEtaMin} ${t('live.min_short', 'min')}`
                    : '--'}
          </span>
          {!isBreakdown && !hasPassed && !reachedTerminus && isApproxEta && busEtaMin != null && (
            <span className="text-[9px] font-semibold uppercase tracking-wide block leading-none mt-0.5" style={{ color: 'rgba(255, 255, 255, 0.78)' }}>
              {t('live.approx_title', 'Approx.')}
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
