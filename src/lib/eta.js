/**
 * Live ETA and Next-Stop Calculations per PRD 8.2 + Phase 9 stabilization.
 *
 * - Projects bus position onto route road path (if available) or stop polyline.
 * - Speed source order:
 *   1) Reported GPS speed if > 1 km/h
 *   2) Speed computed from last 2-3 position updates (distance / time)
 *   3) Default city speed of 20 km/h
 * - Clamped to 8 - 30 km/h for ETA.
 * - Never emits NaN, Infinity, "0 km/h", or null speed values.
 */

import { haversine, normalizePolylineCoords, projectPointOnPolyline, computeWalkTime } from './geo'
import { buildDirectedRouteData } from './tripTracker'

export const MIN_SPEED_KMH = 8
export const MAX_SPEED_KMH = 30
export const DEFAULT_SPEED_KMH = 17
export const DEFAULT_CITY_SPEED_KMH = 20

export function clampEtaSpeed(speedKmh) {
  const num = Number(speedKmh)
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_CITY_SPEED_KMH
  return Math.max(MIN_SPEED_KMH, Math.min(MAX_SPEED_KMH, Math.round(num * 10) / 10))
}

/**
 * Calculates moving average speed clamped between 8 and 30 km/h.
 * @param {Array<number|{speed_kmh: number}>} speedHistory
 * @param {number} [fallbackSpeed=17]
 * @returns {number}
 */
export function computeMovingAverageSpeed(speedHistory = [], fallbackSpeed = DEFAULT_SPEED_KMH) {
  const validSpeeds = (speedHistory || [])
    .map((s) => (typeof s === 'number' ? s : s?.speed_kmh))
    .map((s) => Number(s))
    .filter((s) => Number.isFinite(s) && s > 1)

  if (validSpeeds.length === 0) return fallbackSpeed

  const avg = validSpeeds.reduce((sum, s) => sum + s, 0) / validSpeeds.length
  return Math.max(MIN_SPEED_KMH, Math.min(MAX_SPEED_KMH, Math.round(avg * 10) / 10))
}

/**
 * Resolves bus speed from reported GPS speed, recent position deltas, or default city speed.
 *
 * @param {Object} params
 * @param {number|null|undefined} params.reportedSpeedKmh
 * @param {Array<{lat:number, lng:number, updated_at?:string|number, timestamp?:number, speed_kmh?:number}>} [params.positionHistory]
 * @param {Array<number>} [params.speedHistory]
 * @param {string} [params.status]
 * @returns {{ etaSpeedKmh: number, displaySpeedKmh: number|null, isRealSpeed: boolean, isStationary: boolean }}
 */
export function resolveBusSpeed({
  reportedSpeedKmh,
  positionHistory = [],
  speedHistory = [],
  status = 'active',
} = {}) {
  if (status === 'breakdown' || status === 'paused') {
    return {
      etaSpeedKmh: DEFAULT_CITY_SPEED_KMH,
      displaySpeedKmh: null,
      isRealSpeed: false,
      isStationary: true,
    }
  }

  // 1) Reported GPS speed if > 1 km/h
  if (reportedSpeedKmh !== null && reportedSpeedKmh !== undefined && reportedSpeedKmh !== '') {
    const rep = Number(reportedSpeedKmh)
    if (Number.isFinite(rep) && rep > 1 && rep <= 120) {
      return {
        etaSpeedKmh: clampEtaSpeed(rep),
        displaySpeedKmh: Math.round(rep),
        isRealSpeed: true,
        isStationary: false,
      }
    }
  }

  // 2) Compute speed from last 2-3 valid position updates
  const recentPoints = (positionHistory || [])
    .filter((p) => {
      const lat = Number(p?.lat)
      const lng = Number(p?.lng)
      const ts = p?.timestamp ? Number(p.timestamp) : (p?.updated_at ? new Date(p.updated_at).getTime() : NaN)
      return Number.isFinite(lat) && Number.isFinite(lng) && Number.isFinite(ts)
    })
    .slice(-3)

  if (recentPoints.length >= 2) {
    let totalKm = 0
    let totalHours = 0
    for (let i = 1; i < recentPoints.length; i++) {
      const prev = recentPoints[i - 1]
      const curr = recentPoints[i]
      const prevTs = prev.timestamp ? Number(prev.timestamp) : new Date(prev.updated_at).getTime()
      const currTs = curr.timestamp ? Number(curr.timestamp) : new Date(curr.updated_at).getTime()
      const dtHours = (currTs - prevTs) / 3600000
      if (dtHours > 0) {
        totalKm += haversine(prev.lat, prev.lng, curr.lat, curr.lng)
        totalHours += dtHours
      }
    }

    const totalMeters = totalKm * 1000
    if (totalMeters <= 10) {
      // Position is not changing (tiny jitter or stationary) -> hide speed, use 20 km/h for ETA
      return {
        etaSpeedKmh: DEFAULT_CITY_SPEED_KMH,
        displaySpeedKmh: null,
        isRealSpeed: false,
        isStationary: true,
      }
    }

    if (totalHours > 0) {
      const derivedKmh = totalKm / totalHours
      if (Number.isFinite(derivedKmh) && derivedKmh > 1 && derivedKmh <= 120) {
        return {
          etaSpeedKmh: clampEtaSpeed(derivedKmh),
          displaySpeedKmh: Math.round(derivedKmh),
          isRealSpeed: true,
          isStationary: false,
        }
      }
      if (Number.isFinite(derivedKmh) && derivedKmh <= 1) {
        return {
          etaSpeedKmh: DEFAULT_CITY_SPEED_KMH,
          displaySpeedKmh: null,
          isRealSpeed: false,
          isStationary: true,
        }
      }
    }
  }

  // Fallback check on speedHistory only for real speeds > 1
  const validHist = (speedHistory || [])
    .map((s) => Number(typeof s === 'number' ? s : s?.speed_kmh))
    .filter((s) => Number.isFinite(s) && s > 1 && s <= 120)

  if (validHist.length > 0) {
    const avg = validHist.reduce((sum, s) => sum + s, 0) / validHist.length
    return {
      etaSpeedKmh: clampEtaSpeed(avg),
      displaySpeedKmh: Math.round(avg),
      isRealSpeed: true,
      isStationary: false,
    }
  }

  // 3) Default city speed 20 km/h (speed is not real so do not show a fake speed line)
  return {
    etaSpeedKmh: DEFAULT_CITY_SPEED_KMH,
    displaySpeedKmh: null,
    isRealSpeed: false,
    isStationary: false,
  }
}

/**
 * Normalizes stops along travel direction.
 * Direction 0: seq ascending (first to last).
 * Direction 1: seq descending (last to first).
 */
export function getDirectedStops(routeStops = [], direction = 0) {
  const sorted = [...routeStops].sort(
    (a, b) => (a.seq ?? a.stop_sequence ?? 0) - (b.seq ?? b.stop_sequence ?? 0)
  )
  return direction === 1 ? sorted.reverse() : sorted
}

/**
 * Detects the next stop and calculates remaining distance and ETA to a target stop (or next stop).
 */
export function calculateBusEta({
  busPosition,
  routeStops = [],
  direction = 0,
  targetStopId,
  speedHistory = [],
  positionHistory = [],
  routeGeometry = null,
  status = 'active',
  trackerState = null,
}) {
  const speedInfo = resolveBusSpeed({
    reportedSpeedKmh: busPosition?.speed_kmh,
    positionHistory,
    speedHistory,
    status,
  })

  const busLat = Number(busPosition?.lat)
  const busLng = Number(busPosition?.lng)
  const hasValidBusPos = Number.isFinite(busLat) && Number.isFinite(busLng)

  if (!hasValidBusPos || routeStops.length === 0) {
    return {
      hasPassed: false,
      reachedTerminus: false,
      isOffRoute: trackerState?.routeState === 'OFF_ROUTE',
      isApproxEta: trackerState?.routeState === 'OFF_ROUTE',
      nextStop: null,
      nextStopIndex: -1,
      remainingKm: 0,
      remainingStopsCount: 0,
      etaMinutes: null,
      speedKmh: speedInfo.etaSpeedKmh,
      displaySpeedKmh: speedInfo.displaySpeedKmh,
      isRealSpeed: speedInfo.isRealSpeed,
      isStationary: speedInfo.isStationary,
      progressPercent: 0,
    }
  }

  const {
    directedStops: directed,
    directedCoords,
    totalKm,
    stopDistancesKm: stopDistances,
  } = buildDirectedRouteData(routeGeometry, routeStops, direction)

  if (directed.length === 0) {
    return {
      hasPassed: false,
      reachedTerminus: false,
      isOffRoute: trackerState?.routeState === 'OFF_ROUTE',
      isApproxEta: trackerState?.routeState === 'OFF_ROUTE',
      nextStop: null,
      nextStopIndex: -1,
      remainingKm: 0,
      remainingStopsCount: 0,
      etaMinutes: null,
      speedKmh: speedInfo.etaSpeedKmh,
      displaySpeedKmh: speedInfo.displaySpeedKmh,
      isRealSpeed: speedInfo.isRealSpeed,
      isStationary: speedInfo.isStationary,
      progressPercent: 0,
    }
  }

  const totalRouteLengthKm = totalKm > 0 ? totalKm : 1
  const isOffRoute = trackerState?.routeState === 'OFF_ROUTE'
  const reachedTerminus = Boolean(trackerState?.reachedTerminus)
  const passedSet = new Set(trackerState?.passedStopIds || [])

  let busKmAlong = trackerState?.lastOnRouteKm
  if (busKmAlong == null) {
    const geomLine = directedCoords.map(([lat, lng]) => ({ lat, lng }))
    const projection = projectPointOnPolyline({ lat: busLat, lng: busLng }, geomLine)
    busKmAlong = Number.isFinite(projection.kmAlongRoute) ? projection.kmAlongRoute : 0
  }

  // Next stop: first stop NOT in passedSet (if no trackerState passedIds yet, first stop ahead of busKmAlong - 30m)
  let nextIdx = -1
  if (passedSet.size > 0) {
    const allPriorPassed = directed.length <= 1 || directed.slice(0, -1).every((s) => passedSet.has(s.stop?.id ?? s.stop_id ?? s.id))
    nextIdx = directed.findIndex((s, i) => {
      const id = s.stop?.id ?? s.stop_id ?? s.id
      if (passedSet.has(id)) return false
      if (i === directed.length - 1 && !allPriorPassed) return false
      return true
    })
  }
  if (nextIdx === -1) {
    nextIdx = 0
    while (nextIdx < stopDistances.length - 1 && busKmAlong > stopDistances[nextIdx] + 0.03) {
      nextIdx++
    }
  }

  if (reachedTerminus) {
    nextIdx = directed.length - 1
    const lastStop = directed[nextIdx]
    return {
      hasPassed: Boolean(targetStopId),
      reachedTerminus: true,
      isOffRoute: false,
      isApproxEta: false,
      nextStop: lastStop,
      nextStopIndex: nextIdx,
      remainingKm: 0,
      remainingStopsCount: 0,
      etaMinutes: null,
      speedKmh: speedInfo.etaSpeedKmh,
      displaySpeedKmh: speedInfo.displaySpeedKmh,
      isRealSpeed: speedInfo.isRealSpeed,
      isStationary: true,
      progressPercent: 100,
    }
  }

  const nextStop = directed[nextIdx] || directed[directed.length - 1]
  const nextStopKmAlong = stopDistances[nextIdx] ?? 0
  const progressPercent =
    trackerState?.progressPercent != null
      ? trackerState.progressPercent
      : Math.min(100, Math.max(0, Math.round((busKmAlong / totalRouteLengthKm) * 100)))
  const speedKmh = speedInfo.etaSpeedKmh

  const computeOffRouteApprox = (destStopObj) => {
    const sLat = Number(destStopObj?.lat)
    const sLng = Number(destStopObj?.lng)
    if (!Number.isFinite(sLat) || !Number.isFinite(sLng)) return { remainingKm: 0, etaMinutes: 1 }
    const remKm = Math.round(haversine(busLat, busLng, sLat, sLng) * 1.4 * 10) / 10
    const etaMin = Math.max(1, Math.round((remKm / speedKmh) * 60))
    return { remainingKm: Math.max(0, remKm), etaMinutes: etaMin }
  }

  // Target Stop calculations
  if (targetStopId) {
    const targetIdx = directed.findIndex((s) => (s.stop?.id ?? s.stop_id ?? s.id) === targetStopId)

    if (targetIdx === -1) {
      return {
        hasPassed: false,
        reachedTerminus: false,
        isOffRoute,
        isApproxEta: isOffRoute,
        nextStop,
        nextStopIndex: nextIdx,
        nextStopKmAlong,
        savedAfterNextStopKm: 0,
        stopsAfterNextCount: 0,
        remainingKm: 0,
        remainingStopsCount: 0,
        etaMinutes: null,
        speedKmh,
        hasSpeed: Boolean(speedInfo.etaSpeedKmh),
        displaySpeedKmh: speedInfo.displaySpeedKmh,
        isRealSpeed: speedInfo.isRealSpeed,
        isStationary: speedInfo.isStationary,
        progressPercent,
      }
    }

    const targetKmAlong = stopDistances[targetIdx]
    const savedAfterNextStopKm = Math.max(0, targetKmAlong - nextStopKmAlong)
    const stopsAfterNextCount = Math.max(0, targetIdx - nextIdx)
    const isTargetPassed = passedSet.has(targetStopId) || (busKmAlong > targetKmAlong + 0.03)

    // Never compute a backwards/negative ETA to a PASSED stop
    if (isTargetPassed) {
      return {
        hasPassed: true,
        reachedTerminus: false,
        isOffRoute,
        isApproxEta: false,
        nextStop,
        nextStopIndex: nextIdx,
        nextStopKmAlong,
        savedAfterNextStopKm: 0,
        stopsAfterNextCount: 0,
        remainingKm: 0,
        remainingStopsCount: 0,
        etaMinutes: null,
        speedKmh,
        hasSpeed: Boolean(speedInfo.etaSpeedKmh),
        displaySpeedKmh: speedInfo.displaySpeedKmh,
        isRealSpeed: speedInfo.isRealSpeed,
        isStationary: speedInfo.isStationary,
        progressPercent,
      }
    }

    if (isOffRoute) {
      const targetStopObj = directed[targetIdx]?.stop || directed[targetIdx]
      const offInfo = computeOffRouteApprox(targetStopObj)
      return {
        hasPassed: false,
        reachedTerminus: false,
        isOffRoute: true,
        isApproxEta: true,
        nextStop,
        nextStopIndex: nextIdx,
        nextStopKmAlong,
        savedAfterNextStopKm,
        stopsAfterNextCount,
        remainingKm: offInfo.remainingKm,
        remainingStopsCount: Math.max(0, targetIdx - nextIdx),
        etaMinutes: offInfo.etaMinutes,
        speedKmh,
        hasSpeed: Boolean(speedInfo.etaSpeedKmh),
        displaySpeedKmh: speedInfo.displaySpeedKmh,
        isRealSpeed: speedInfo.isRealSpeed,
        isStationary: speedInfo.isStationary,
        progressPercent,
      }
    }

    const remainingKm = Math.max(0, targetKmAlong - busKmAlong)
    const remainingStopsCount = Math.max(0, targetIdx - nextIdx)
    const rawMinutes = (remainingKm / speedKmh) * 60 + remainingStopsCount * 0.5
    const etaMinutes = Number.isFinite(rawMinutes) ? Math.max(1, Math.round(rawMinutes)) : 1

    return {
      hasPassed: false,
      reachedTerminus: false,
      isOffRoute: false,
      isApproxEta: false,
      nextStop,
      nextStopIndex: nextIdx,
      nextStopKmAlong,
      savedAfterNextStopKm,
      stopsAfterNextCount,
      remainingKm: Math.round(remainingKm * 10) / 10,
      remainingStopsCount,
      etaMinutes,
      speedKmh,
      hasSpeed: Boolean(speedInfo.etaSpeedKmh),
      displaySpeedKmh: speedInfo.displaySpeedKmh,
      isRealSpeed: speedInfo.isRealSpeed,
      isStationary: speedInfo.isStationary,
      progressPercent,
    }
  }

  // Next stop ETA if no target stop specified
  if (isOffRoute) {
    const offInfo = computeOffRouteApprox(nextStop?.stop || nextStop)
    return {
      hasPassed: false,
      reachedTerminus: false,
      isOffRoute: true,
      isApproxEta: true,
      nextStop,
      nextStopIndex: nextIdx,
      nextStopKmAlong,
      savedAfterNextStopKm: 0,
      stopsAfterNextCount: 0,
      remainingKm: offInfo.remainingKm,
      remainingStopsCount: Math.max(0, directed.length - 1 - nextIdx),
      etaMinutes: offInfo.etaMinutes,
      speedKmh,
      hasSpeed: Boolean(speedInfo.etaSpeedKmh),
      displaySpeedKmh: speedInfo.displaySpeedKmh,
      isRealSpeed: speedInfo.isRealSpeed,
      isStationary: speedInfo.isStationary,
      progressPercent,
    }
  }

  const distToNext = Math.max(0, stopDistances[nextIdx] - busKmAlong)
  const rawEtaToNext = (distToNext / speedKmh) * 60
  const etaToNext = Number.isFinite(rawEtaToNext) ? Math.max(1, Math.round(rawEtaToNext)) : 1

  return {
    hasPassed: false,
    reachedTerminus: false,
    isOffRoute: false,
    isApproxEta: false,
    nextStop,
    nextStopIndex: nextIdx,
    nextStopKmAlong,
    savedAfterNextStopKm: 0,
    stopsAfterNextCount: 0,
    remainingKm: Math.round(distToNext * 10) / 10,
    remainingStopsCount: Math.max(0, directed.length - 1 - nextIdx),
    etaMinutes: etaToNext,
    speedKmh,
    hasSpeed: Boolean(speedInfo.etaSpeedKmh),
    displaySpeedKmh: speedInfo.displaySpeedKmh,
    isRealSpeed: speedInfo.isRealSpeed,
    isStationary: speedInfo.isStationary,
    progressPercent,
  }
}

/**
 * Resolves ONE consistent boarding stop ("Your stop") used by both the blue banner
 * and the selected bus card:
 * 1) Searched journey boarding stop (`boardingStopId`) if on this route
 * 2) Otherwise the nearest upcoming stop ahead of the bus along the route path
 * Also returns bus ETA to both the bus's immediate next stop and the chosen boarding stop.
 */
export function resolveBoardingStop({
  boardingStopId = null,
  tripRouteStops = [],
  direction = 0,
  busPosition = null,
  userPosition = null,
  routeGeometry = null,
  speedHistory = [],
  positionHistory = [],
  status = 'active',
  trackerState = null,
} = {}) {
  const directed = getDirectedStops(tripRouteStops, direction).filter((rs) => {
    const s = rs?.stop || rs
    const lat = Number(s?.lat)
    const lng = Number(s?.lng)
    return Number.isFinite(lat) && Number.isFinite(lng)
  })

  if (directed.length === 0) {
    return {
      boardingStop: null,
      isFromJourney: false,
      nextStopEta: null,
      boardingStopEta: null,
      aheadCatchableStop: null,
      nearestRouteStop: null,
    }
  }

  const nextStopEta = calculateBusEta({
    busPosition,
    routeStops: directed,
    direction: 0, // already directed
    speedHistory,
    positionHistory,
    routeGeometry,
    status,
    trackerState,
  })

  let boardingStop = null
  let isFromJourney = false

  if (boardingStopId) {
    const chosen = directed.find(
      (rs) => (rs.stop?.id || rs.stop_id || rs.id) === boardingStopId
    )
    if (chosen) {
      boardingStop = chosen.stop || chosen
      isFromJourney = true
    }
  }

  const uLat = Number(userPosition?.lat)
  const uLng = Number(userPosition?.lng)
  const hasUserPos = Number.isFinite(uLat) && Number.isFinite(uLng)

  const startIdx =
    Number.isInteger(nextStopEta?.nextStopIndex) && nextStopEta.nextStopIndex >= 0
      ? nextStopEta.nextStopIndex
      : 0
  const passedSet = new Set(trackerState?.passedStopIds || [])
  const upcomingStops = directed.slice(startIdx).filter((rs) => {
    const id = rs.stop?.id || rs.stop_id || rs.id
    return !passedSet.has(id)
  })
  const candidates = upcomingStops.length > 0 ? upcomingStops : directed

  let nearestRouteStop = null
  let nearestReachableStop = null
  let minNearestDist = Infinity
  let minReachableDist = Infinity

  if (hasUserPos) {
    for (const rs of candidates) {
      const s = rs.stop || rs
      const d = haversine(uLat, uLng, Number(s.lat), Number(s.lng))
      const walkInfo = computeWalkTime({ lat: uLat, lng: uLng }, s, { approximateMultiplier: 1.3 })
      const eta = calculateBusEta({
        busPosition,
        routeStops: directed,
        direction: 0,
        targetStopId: s.id,
        speedHistory,
        positionHistory,
        routeGeometry,
        status,
        trackerState,
      })

      if (d < minNearestDist) {
        minNearestDist = d
        nearestRouteStop = {
          stop: s,
          straightDistKm: d,
          walkMinutes: walkInfo?.walkMinutes ?? null,
          distanceMeters: walkInfo?.distanceMeters ?? null,
          busEtaMinutes: eta?.etaMinutes ?? null,
        }
      }

      if (
        walkInfo &&
        eta &&
        !eta.hasPassed &&
        Number.isFinite(eta.etaMinutes) &&
        walkInfo.walkMinutes <= eta.etaMinutes &&
        d < minReachableDist
      ) {
        minReachableDist = d
        nearestReachableStop = {
          stop: s,
          straightDistKm: d,
          walkMinutes: walkInfo.walkMinutes,
          distanceMeters: walkInfo.distanceMeters,
          busEtaMinutes: eta.etaMinutes,
        }
      }
    }
  }

  // Strictly prefer nearest stop ahead within reach (walk <= ETA), else nearest stop ahead
  if (!boardingStop && hasUserPos) {
    boardingStop = nearestReachableStop?.stop || nearestRouteStop?.stop || null
  }

  const noStopAheadNearUser =
    !isFromJourney &&
    hasUserPos &&
    (candidates.length === 0 || minNearestDist > 2.0)

  if (!boardingStop) {
    boardingStop = nextStopEta?.nextStop?.stop || nextStopEta?.nextStop || directed[0]?.stop || directed[0]
  }

  const targetId = boardingStop?.id || boardingStop?.stop_id
  const boardingStopEta = targetId
    ? calculateBusEta({
        busPosition,
        routeStops: directed,
        direction: 0, // already directed
        targetStopId: targetId,
        speedHistory,
        positionHistory,
        routeGeometry,
        status,
        trackerState,
      })
    : nextStopEta

  // Find nearest stop AHEAD of the bus that passenger can still reach in time (walkMin <= busEtaMin)
  let aheadCatchableStop = null
  if (hasUserPos && !nextStopEta?.reachedTerminus) {
    let bestWalkDist = Infinity
    for (const rs of upcomingStops) {
      const s = rs.stop || rs
      if (!s?.id || s.id === targetId) continue
      const walk = computeWalkTime({ lat: uLat, lng: uLng }, s, { approximateMultiplier: 1.3 })
      const stopEta = calculateBusEta({
        busPosition,
        routeStops: directed,
        direction: 0,
        targetStopId: s.id,
        speedHistory,
        positionHistory,
        routeGeometry,
        status,
        trackerState,
      })
      if (
        walk &&
        stopEta &&
        !stopEta.hasPassed &&
        Number.isFinite(stopEta.etaMinutes) &&
        walk.walkMinutes <= stopEta.etaMinutes &&
        walk.distanceMeters < bestWalkDist
      ) {
        bestWalkDist = walk.distanceMeters
        aheadCatchableStop = {
          stop: s,
          walkMinutes: walk.walkMinutes,
          distanceMeters: walk.distanceMeters,
          busEtaMinutes: stopEta.etaMinutes,
        }
      }
    }
  }

  return {
    boardingStop,
    isFromJourney,
    nextStopEta,
    boardingStopEta,
    aheadCatchableStop,
    nearestRouteStop,
    noStopAheadNearUser,
  }
}
