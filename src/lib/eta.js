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

import { haversine, normalizePolylineCoords, projectPointOnPolyline } from './geo'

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

  const directed = getDirectedStops(routeStops, direction).filter((rs) => {
    const lat = Number(rs.stop?.lat ?? rs.lat)
    const lng = Number(rs.stop?.lng ?? rs.lng)
    return Number.isFinite(lat) && Number.isFinite(lng)
  })

  if (directed.length === 0) {
    return {
      hasPassed: false,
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

  const stopPolyline = directed.map((s) => ({
    lat: Number(s.stop?.lat ?? s.lat),
    lng: Number(s.stop?.lng ?? s.lng),
  }))

  // Prefer saved OSRM route geometry if available for accurate route-path projection
  const geomCoords = normalizePolylineCoords(routeGeometry)
  const directedGeom =
    geomCoords.length >= 2
      ? (direction === 1 ? [...geomCoords].reverse() : geomCoords).map(([lat, lng]) => ({ lat, lng }))
      : null

  let busKmAlong = 0
  let stopDistances = []
  let totalRouteLengthKm = 1

  if (directedGeom && directedGeom.length >= 2) {
    const busProj = projectPointOnPolyline({ lat: busLat, lng: busLng }, directedGeom)
    busKmAlong = Number.isFinite(busProj.kmAlongRoute) ? busProj.kmAlongRoute : 0

    let geomTotal = 0
    for (let i = 0; i < directedGeom.length - 1; i++) {
      geomTotal += haversine(
        directedGeom[i].lat,
        directedGeom[i].lng,
        directedGeom[i + 1].lat,
        directedGeom[i + 1].lng
      )
    }
    totalRouteLengthKm = geomTotal > 0 ? geomTotal : 1

    let prevStopKm = 0
    stopDistances = stopPolyline.map((pt, idx) => {
      if (idx === 0) return 0
      const p = projectPointOnPolyline(pt, directedGeom)
      const km = Number.isFinite(p.kmAlongRoute) ? Math.max(prevStopKm, p.kmAlongRoute) : prevStopKm
      prevStopKm = km
      return km
    })
  } else {
    const projection = projectPointOnPolyline({ lat: busLat, lng: busLng }, stopPolyline)
    busKmAlong = Number.isFinite(projection.kmAlongRoute) ? projection.kmAlongRoute : 0

    let cumulativeDist = 0
    stopDistances = [0]
    for (let i = 0; i < stopPolyline.length - 1; i++) {
      cumulativeDist += haversine(
        stopPolyline[i].lat,
        stopPolyline[i].lng,
        stopPolyline[i + 1].lat,
        stopPolyline[i + 1].lng
      )
      stopDistances.push(cumulativeDist)
    }
    totalRouteLengthKm = cumulativeDist > 0 ? cumulativeDist : 1
  }

  // Detect Next Stop: first stop where stop distance > bus projected distance (with 50m tolerance)
  let nextIdx = 0
  while (nextIdx < stopDistances.length - 1 && busKmAlong >= stopDistances[nextIdx] - 0.05) {
    nextIdx++
  }

  const nextStop = directed[nextIdx] || directed[directed.length - 1]
  const progressPercent = Math.min(100, Math.max(0, Math.round((busKmAlong / totalRouteLengthKm) * 100)))
  const speedKmh = speedInfo.etaSpeedKmh

  // Target Stop calculations
  if (targetStopId) {
    const targetIdx = directed.findIndex((s) => (s.stop?.id ?? s.stop_id ?? s.id) === targetStopId)

    if (targetIdx === -1) {
      return {
        hasPassed: false,
        nextStop,
        nextStopIndex: nextIdx,
        remainingKm: 0,
        remainingStopsCount: 0,
        etaMinutes: null,
        speedKmh,
        displaySpeedKmh: speedInfo.displaySpeedKmh,
        isRealSpeed: speedInfo.isRealSpeed,
        isStationary: speedInfo.isStationary,
        progressPercent,
      }
    }

    const targetKmAlong = stopDistances[targetIdx]

    // If bus is past target stop by more than 100 meters
    if (busKmAlong > targetKmAlong + 0.1) {
      return {
        hasPassed: true,
        nextStop,
        nextStopIndex: nextIdx,
        remainingKm: 0,
        remainingStopsCount: 0,
        etaMinutes: null,
        speedKmh,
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
      nextStop,
      nextStopIndex: nextIdx,
      remainingKm: Math.round(remainingKm * 10) / 10,
      remainingStopsCount,
      etaMinutes,
      speedKmh,
      displaySpeedKmh: speedInfo.displaySpeedKmh,
      isRealSpeed: speedInfo.isRealSpeed,
      isStationary: speedInfo.isStationary,
      progressPercent,
    }
  }

  // Next stop ETA if no target stop specified
  const distToNext = Math.max(0, stopDistances[nextIdx] - busKmAlong)
  const rawEtaToNext = (distToNext / speedKmh) * 60
  const etaToNext = Number.isFinite(rawEtaToNext) ? Math.max(1, Math.round(rawEtaToNext)) : 1

  return {
    hasPassed: false,
    nextStop,
    nextStopIndex: nextIdx,
    remainingKm: Math.round(distToNext * 10) / 10,
    remainingStopsCount: Math.max(0, directed.length - 1 - nextIdx),
    etaMinutes: etaToNext,
    speedKmh,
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

  if (!boardingStop && hasUserPos) {
    const startIdx =
      Number.isInteger(nextStopEta?.nextStopIndex) && nextStopEta.nextStopIndex >= 0
        ? nextStopEta.nextStopIndex
        : 0
    const upcomingStops = directed.slice(startIdx)
    const candidates = upcomingStops.length > 0 ? upcomingStops : directed

    let minDist = Infinity
    for (const rs of candidates) {
      const s = rs.stop || rs
      const d = haversine(uLat, uLng, Number(s.lat), Number(s.lng))
      if (d < minDist) {
        minDist = d
        boardingStop = s
      }
    }
  }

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
      })
    : nextStopEta

  return {
    boardingStop,
    isFromJourney,
    nextStopEta,
    boardingStopEta,
  }
}
