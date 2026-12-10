/**
 * Off-Route Detour Router
 *
 * Calculates road-following detour paths from an off-route bus to the next stop ahead
 * (evaluating both direct bus -> nextStop and bus -> rejoinPoint -> nextStop),
 * enforces strict OSRM rate limits & exponential backoff, trims travelled prefixes
 * within 40 m, keeps last good detour for up to 60 s on error, and smooths ETA over 3 samples.
 */

import { haversine, projectPointOnPolyline, splitPolylineAtKm } from './geo'
import { findRejoinPointOnRoute } from './tripTracker'

const OSRM_DRIVING_URL = 'https://router.project-osrm.org/route/v1/driving'
export const DETOUR_TIMEOUT_MS = 4000
export const DETOUR_MIN_COOLDOWN_MS = 15000 // <= 1 OSRM request per bus per 15s
export const DETOUR_RECALC_TIME_MS = 20000 // recalculate when >150m moved AND >=20s elapsed (whichever later)
export const DETOUR_RECALC_MOVE_M = 150
export const DETOUR_REUSE_RADIUS_M = 40 // reuse cached detour & trim while within 40m
export const DETOUR_LAST_GOOD_TTL_MS = 60000 // keep last good detour up to 60s if OSRM fails

const detourCacheByTrip = new Map()

export function resetDetourCaches() {
  for (const entry of detourCacheByTrip.values()) {
    try {
      entry?.abortController?.abort()
    } catch (_) {
      // Ignore abort cleanup error
    }
  }
  detourCacheByTrip.clear()
}

export function clearDetourForTrip(tripId) {
  if (!tripId) return
  const existing = detourCacheByTrip.get(tripId)
  if (existing?.abortController) {
    try {
      existing.abortController.abort()
    } catch (_) {
      // Ignore abort cleanup
    }
  }
  detourCacheByTrip.delete(tripId)
}

export function getEpisodeDetourMetrics(tripId) {
  const entry = detourCacheByTrip.get(tripId)
  if (!entry) {
    return {
      detourCalculated: false,
      detourDistanceM: 0,
      osrmFailures: 0,
    }
  }
  return {
    detourCalculated: Boolean(entry.detourCalculated),
    detourDistanceM: Math.round(entry.maxDetourDistanceM || entry.distanceMeters || 0),
    osrmFailures: entry.osrmFailures || 0,
  }
}

function getOrCreateEntry(tripId) {
  let entry = detourCacheByTrip.get(tripId)
  if (!entry) {
    entry = {
      tripId,
      targetStopId: null,
      polyline: [],
      distanceMeters: 0,
      osrmDurationSec: null,
      mode: null,
      calculatedAt: 0,
      calcFromPos: null,
      isFallbackStraight: false,
      lastReqAt: 0,
      consecutiveErrors: 0,
      nextRetryAt: 0,
      osrmFailures: 0,
      detourCalculated: false,
      maxDetourDistanceM: 0,
      lastGoodPolyline: [],
      lastGoodDistanceMeters: 0,
      lastGoodDurationSec: null,
      lastGoodAt: 0,
      lastGoodTargetStopId: null,
      etaHistory: [],
      abortController: null,
    }
    detourCacheByTrip.set(tripId, entry)
  }
  return entry
}

function polylineLengthKm(coords = []) {
  let km = 0
  for (let i = 0; i < coords.length - 1; i++) {
    km += haversine(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1])
  }
  return km
}

function slicePolylineBetweenKm(directedCoords = [], fromKm = 0, toKm = 0) {
  if (!directedCoords || directedCoords.length < 2 || toKm <= fromKm) return []
  const tail = splitPolylineAtKm(directedCoords, fromKm, 0).remainingPath
  if (tail.length < 2) return []
  const targetLenKm = toKm - fromKm
  return splitPolylineAtKm(tail, targetLenKm, 0).coveredPath
}

function buildOsrmFetchOptions(signal) {
  const opts = { signal }
  // Browsers auto-attach Referer cleanly; User-Agent header is restricted in XHR/fetch in browsers
  if (typeof window === 'undefined') {
    opts.headers = {
      'User-Agent': 'NammooruBus/1.0 (+https://nammoorubus.vercel.app)',
    }
  }
  return opts
}

async function requestOsrmLeg(fromPos, toPos, externalSignal) {
  const url = `${OSRM_DRIVING_URL}/${Number(fromPos.lng).toFixed(6)},${Number(fromPos.lat).toFixed(6)};${Number(toPos.lng).toFixed(6)},${Number(toPos.lat).toFixed(6)}?overview=full&geometries=geojson`
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), DETOUR_TIMEOUT_MS)

  const onExternalAbort = () => controller.abort()
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timeoutId)
      throw new DOMException('Aborted', 'AbortError')
    }
    externalSignal.addEventListener('abort', onExternalAbort, { once: true })
  }

  try {
    const res = await fetch(url, buildOsrmFetchOptions(controller.signal))
    clearTimeout(timeoutId)

    if (res.status === 429) {
      const err = new Error('OSRM rate limited (429)')
      err.isRateLimit = true
      throw err
    }
    if (!res.ok) {
      throw new Error(`OSRM HTTP ${res.status}`)
    }

    const json = await res.json()
    const route = json?.routes?.[0]
    const coords = (route?.geometry?.coordinates || []).map(([lng, lat]) => [lat, lng])
    if (coords.length < 2) {
      throw new Error('OSRM empty route geometry')
    }
    return {
      polyline: coords,
      distanceMeters: Math.max(0, Math.round(route.distance || polylineLengthKm(coords) * 1000)),
      durationSec: Number.isFinite(Number(route.duration)) ? Number(route.duration) : null,
    }
  } finally {
    clearTimeout(timeoutId)
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort)
    }
  }
}

export function buildStraightFallbackDetour(busPos, stopPos) {
  const bLat = Number(busPos?.lat)
  const bLng = Number(busPos?.lng)
  const sLat = Number(stopPos?.lat)
  const sLng = Number(stopPos?.lng)
  if (![bLat, bLng, sLat, sLng].every(Number.isFinite)) return null

  const distKm = haversine(bLat, bLng, sLat, sLng) * 1.4
  return {
    polyline: [
      [bLat, bLng],
      [sLat, sLng],
    ],
    distanceMeters: Math.max(0, Math.round(distKm * 1000)),
    osrmDurationSec: null,
    mode: 'fallback',
    isFallbackStraight: true,
    isApproximate: true,
  }
}

/**
 * Computes smoothed detour ETA (moving average of last 3 values).
 * Uses `detourDistanceKm / clampedSpeedKmh`, falling back to `osrmDurationSec` only when speed is missing.
 */
export function computeSmoothedDetourEta({
  tripId,
  stopId,
  distanceMeters,
  extraSavedKm = 0,
  extraStops = 0,
  clampedSpeedKmh = 20,
  osrmDurationSec = null,
  hasSpeed = true,
}) {
  const detourKm = Math.max(0, (Number(distanceMeters) || 0) / 1000)
  const extraKm = Math.max(0, Number(extraSavedKm) || 0)

  let rawMin
  if (hasSpeed && Number.isFinite(Number(clampedSpeedKmh)) && Number(clampedSpeedKmh) > 0) {
    rawMin = ((detourKm + extraKm) / Number(clampedSpeedKmh)) * 60 + extraStops * 0.5
  } else if (Number.isFinite(Number(osrmDurationSec)) && Number(osrmDurationSec) > 0) {
    const speedFallback = 20
    rawMin = Number(osrmDurationSec) / 60 + (extraKm / speedFallback) * 60 + extraStops * 0.5
  } else {
    rawMin = ((detourKm + extraKm) / 20) * 60 + extraStops * 0.5
  }

  const boundedRaw = Math.max(1, rawMin)
  if (!tripId) {
    return Math.max(1, Math.round(boundedRaw))
  }

  const entry = getOrCreateEntry(tripId)
  if (stopId && entry.etaTargetStopId !== stopId) {
    entry.etaHistory = []
    entry.etaTargetStopId = stopId
  }

  entry.etaHistory.push(boundedRaw)
  if (entry.etaHistory.length > 3) {
    entry.etaHistory = entry.etaHistory.slice(-3)
  }
  const avg = entry.etaHistory.reduce((sum, v) => sum + v, 0) / entry.etaHistory.length
  return Math.max(1, Math.round(avg))
}

/**
 * Trims a cached detour polyline from the bus's current position if within 40m of it.
 */
function trimDetourToBus(polyline = [], totalDistM = 0, busPos = null) {
  if (!polyline || polyline.length < 2 || !busPos) {
    return { polyline, distanceMeters: totalDistM, distToDetourM: Infinity }
  }
  const objLine = polyline.map(([lat, lng]) => ({ lat, lng }))
  const proj = projectPointOnPolyline({ lat: Number(busPos.lat), lng: Number(busPos.lng) }, objLine)
  const distToDetourM = Math.round((proj.distKm || 0) * 1000)

  if (distToDetourM <= DETOUR_REUSE_RADIUS_M && proj.point) {
    const fullKm = polylineLengthKm(polyline)
    const travelledKm = Math.max(0, proj.kmAlongRoute || 0)
    const ratioLeft = fullKm > 0 ? Math.max(0, (fullKm - travelledKm) / fullKm) : 1
    const trimmed = [
      [proj.point.lat, proj.point.lng],
      ...polyline.slice((proj.segmentIndex || 0) + 1),
    ]
    return {
      polyline: trimmed.length >= 2 ? trimmed : polyline,
      distanceMeters: Math.max(10, Math.round(totalDistM * ratioLeft)),
      distToDetourM,
    }
  }
  return { polyline, distanceMeters: totalDistM, distToDetourM }
}

/**
 * Synchronous read of the active detour snapshot (reusing/trimming cached path or falling back after 60s).
 */
export function getCachedDetour(tripId, busPos, nextStopPos, nowMs = Date.now()) {
  if (!tripId || !busPos || !nextStopPos) return null
  const entry = detourCacheByTrip.get(tripId)
  const fallback = buildStraightFallbackDetour(busPos, nextStopPos)
  if (!entry) return fallback

  if (entry.polyline?.length >= 2 && !entry.isFallbackStraight) {
    if (nowMs - entry.lastGoodAt <= DETOUR_LAST_GOOD_TTL_MS || entry.consecutiveErrors === 0) {
      const trimmed = trimDetourToBus(entry.polyline, entry.distanceMeters, busPos)
      return {
        polyline: trimmed.polyline,
        distanceMeters: trimmed.distanceMeters,
        osrmDurationSec: entry.osrmDurationSec,
        mode: entry.mode,
        isFallbackStraight: false,
        isApproximate: true,
        distToDetourM: trimmed.distToDetourM,
      }
    }
  }

  return fallback
}

/**
 * Computes or refreshes the detour path when OFF_ROUTE, strictly following:
 * - Only runs when tab/map is visible
 * - Compares Option A (bus -> nextStop) and Option B (bus -> rejoinPoint + remaining saved route)
 * - Reuses & trims cached detour while bus is within 40m
 * - Recalculates when moved > 150m AND >= 20s elapsed, floored by 15s min cooldown per bus
 * - Cancels previous request when a new one starts
 * - Retains last good detour up to 60s on failure/429 with exponential backoff (15s, 30s, 60s)
 */
export async function updateOffRouteDetour({
  tripId,
  busPos,
  nextStop,
  nextStopKm = 0,
  routeGeometry = null,
  lastOnRouteKm = 0,
  direction = 0,
  nowMs = Date.now(),
  ignoreVisibility = false,
} = {}) {
  const stopPos = nextStop?.stop || nextStop
  const stopId = stopPos?.id || nextStop?.stop_id
  const bLat = Number(busPos?.lat)
  const bLng = Number(busPos?.lng)
  const sLat = Number(stopPos?.lat)
  const sLng = Number(stopPos?.lng)

  if (!tripId || ![bLat, bLng, sLat, sLng].every(Number.isFinite)) {
    return null
  }

  const entry = getOrCreateEntry(tripId)
  const fallback = buildStraightFallbackDetour({ lat: bLat, lng: bLng }, { lat: sLat, lng: sLng })

  const targetChanged = stopId && entry.targetStopId && entry.targetStopId !== stopId
  if (targetChanged) {
    entry.targetStopId = stopId
    entry.polyline = []
    entry.distanceMeters = 0
    entry.calculatedAt = 0
    entry.calcFromPos = null
    entry.isFallbackStraight = false
    entry.etaHistory = []
  }

  // Page/map visibility guard
  if (!ignoreVisibility && typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    return getCachedDetour(tripId, { lat: bLat, lng: bLng }, { lat: sLat, lng: sLng }, nowMs)
  }

  // 1. Check if cached good detour is still valid and bus is within 40m of it -> reuse & trim cleanly
  if (entry.polyline?.length >= 2 && !entry.isFallbackStraight && !targetChanged) {
    const trimmed = trimDetourToBus(entry.polyline, entry.distanceMeters, { lat: bLat, lng: bLng })
    if (trimmed.distToDetourM <= DETOUR_REUSE_RADIUS_M) {
      return {
        polyline: trimmed.polyline,
        distanceMeters: trimmed.distanceMeters,
        osrmDurationSec: entry.osrmDurationSec,
        mode: entry.mode,
        isFallbackStraight: false,
        isApproximate: true,
        fromCacheTrim: true,
      }
    }
  }

  // 2. Determine whether recalculation triggers are met
  const hasExisting = entry.polyline?.length >= 2 && !entry.isFallbackStraight && !targetChanged
  const movedFromCalcM = entry.calcFromPos
    ? haversine(entry.calcFromPos.lat, entry.calcFromPos.lng, bLat, bLng) * 1000
    : Infinity
  const elapsedFromCalcMs = entry.calculatedAt ? nowMs - entry.calculatedAt : Infinity
  const needsTrigger =
    !hasExisting ||
    targetChanged ||
    (movedFromCalcM > DETOUR_RECALC_MOVE_M && elapsedFromCalcMs >= DETOUR_RECALC_TIME_MS)

  const withinCooldown = entry.lastReqAt > 0 && nowMs - entry.lastReqAt < DETOUR_MIN_COOLDOWN_MS
  const withinBackoff = entry.nextRetryAt > 0 && nowMs < entry.nextRetryAt

  if (!needsTrigger || withinCooldown || withinBackoff) {
    // Keep last good detour up to 60s before dropping to straight dotted fallback
    if (entry.lastGoodPolyline?.length >= 2 && entry.lastGoodTargetStopId === stopId && nowMs - entry.lastGoodAt <= DETOUR_LAST_GOOD_TTL_MS) {
      const trimmed = trimDetourToBus(entry.lastGoodPolyline, entry.lastGoodDistanceMeters, { lat: bLat, lng: bLng })
      return {
        polyline: trimmed.polyline,
        distanceMeters: trimmed.distanceMeters,
        osrmDurationSec: entry.lastGoodDurationSec,
        mode: entry.mode || 'direct',
        isFallbackStraight: false,
        isApproximate: true,
      }
    }
    return hasExisting
      ? getCachedDetour(tripId, { lat: bLat, lng: bLng }, { lat: sLat, lng: sLng }, nowMs)
      : fallback
  }

  // Cancel previous in-flight request before starting new calculation
  if (entry.abortController) {
    try {
      entry.abortController.abort()
    } catch (_) {
      // Ignore abort cleanup
    }
  }
  const ac = new AbortController()
  entry.abortController = ac
  entry.lastReqAt = nowMs
  entry.targetStopId = stopId

  try {
    // Evaluate Option A: raw bus -> nextStop (direct detour)
    const optionAPromise = requestOsrmLeg({ lat: bLat, lng: bLng }, { lat: sLat, lng: sLng }, ac.signal)

    // Evaluate Option B: raw bus -> rejoinPoint on saved route + remaining saved route to nextStop
    const rejoin = findRejoinPointOnRoute(
      { lat: bLat, lng: bLng },
      routeGeometry,
      lastOnRouteKm,
      direction
    )
    const shouldEvalRejoin =
      rejoin &&
      Number.isFinite(nextStopKm) &&
      rejoin.kmAlongRoute < nextStopKm - 0.08

    const optionBPromise = shouldEvalRejoin
      ? requestOsrmLeg({ lat: bLat, lng: bLng }, { lat: rejoin.lat, lng: rejoin.lng }, ac.signal)
          .then((prefix) => {
            const savedSlice = slicePolylineBetweenKm(
              rejoin.orderedCoords,
              rejoin.kmAlongRoute,
              nextStopKm
            )
            const savedSliceDistM = Math.max(0, Math.round((nextStopKm - rejoin.kmAlongRoute) * 1000))
            const combined = savedSlice.length >= 2
              ? [...prefix.polyline, ...savedSlice.slice(1)]
              : prefix.polyline
            return {
              polyline: combined,
              distanceMeters: prefix.distanceMeters + savedSliceDistM,
              durationSec: prefix.durationSec,
            }
          })
          .catch(() => null)
      : Promise.resolve(null)

    const [optA, optB] = await Promise.all([optionAPromise, optionBPromise])

    let chosen = { ...optA, mode: 'direct' }
    if (optB && optB.polyline?.length >= 2 && optB.distanceMeters < optA.distanceMeters) {
      chosen = { ...optB, mode: 'rejoin' }
    }

    if (typeof console !== 'undefined' && console.debug) {
      console.debug(`[Detour] trip=${tripId} mode=${chosen.mode} dist=${chosen.distanceMeters}m`)
    }

    entry.polyline = chosen.polyline
    entry.distanceMeters = chosen.distanceMeters
    entry.osrmDurationSec = chosen.durationSec
    entry.mode = chosen.mode
    entry.calculatedAt = nowMs
    entry.calcFromPos = { lat: bLat, lng: bLng }
    entry.isFallbackStraight = false
    entry.consecutiveErrors = 0
    entry.nextRetryAt = 0
    entry.detourCalculated = true
    entry.maxDetourDistanceM = Math.max(entry.maxDetourDistanceM || 0, chosen.distanceMeters)
    entry.lastGoodPolyline = chosen.polyline
    entry.lastGoodDistanceMeters = chosen.distanceMeters
    entry.lastGoodDurationSec = chosen.durationSec
    entry.lastGoodAt = nowMs
    entry.lastGoodTargetStopId = stopId

    return {
      polyline: chosen.polyline,
      distanceMeters: chosen.distanceMeters,
      osrmDurationSec: chosen.durationSec,
      mode: chosen.mode,
      isFallbackStraight: false,
      isApproximate: true,
    }
  } catch (err) {
    if (err?.name === 'AbortError' && ac.signal.aborted && entry.abortController !== ac) {
      // Cancelled cleanly by a newer calculation
      return getCachedDetour(tripId, { lat: bLat, lng: bLng }, { lat: sLat, lng: sLng }, nowMs)
    }

    entry.osrmFailures = (entry.osrmFailures || 0) + 1
    entry.consecutiveErrors = (entry.consecutiveErrors || 0) + 1
    const backoffMs = Math.min(60000, 15000 * Math.pow(2, entry.consecutiveErrors - 1))
    entry.nextRetryAt = nowMs + backoffMs

    if (
      entry.lastGoodPolyline?.length >= 2 &&
      entry.lastGoodTargetStopId === stopId &&
      nowMs - entry.lastGoodAt <= DETOUR_LAST_GOOD_TTL_MS
    ) {
      const trimmed = trimDetourToBus(entry.lastGoodPolyline, entry.lastGoodDistanceMeters, { lat: bLat, lng: bLng })
      return {
        polyline: trimmed.polyline,
        distanceMeters: trimmed.distanceMeters,
        osrmDurationSec: entry.lastGoodDurationSec,
        mode: entry.mode || 'direct',
        isFallbackStraight: false,
        isApproximate: true,
      }
    }

    entry.polyline = fallback.polyline
    entry.distanceMeters = fallback.distanceMeters
    entry.mode = 'fallback'
    entry.isFallbackStraight = true
    return fallback
  } finally {
    if (entry.abortController === ac) {
      entry.abortController = null
    }
  }
}
