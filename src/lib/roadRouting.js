/**
 * Road Routing & Geometry Service using OpenStreetMap / OSRM public APIs.
 * Supports:
 * - Single source of truth getRoutePath / getRoutePathSync (DB -> Cache/OSRM -> Approximate fallback)
 * - Driving route geometry following actual roads
 * - Walking route geometry with per-stop 30s throttle & 1.3x approximate fallback
 * - Snap-to-road for stop placement in Admin
 * - 7-day localStorage caching + in-memory cache
 */

import { haversine, normalizePolylineCoords } from './geo'

const OSRM_DRIVING_URL = 'https://router.project-osrm.org/route/v1/driving'
const OSRM_WALKING_URL = 'https://routing.openstreetmap.de/routed-foot/route/v1/foot'
const OSRM_NEAREST_URL = 'https://router.project-osrm.org/nearest/v1/driving'
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000 // 7 days
const WALK_THROTTLE_MS = 30 * 1000 // At most 1 OSRM request per stop per 30s
const OFF_ROUTE_THROTTLE_MS = 15 * 1000 // At most 1 OSRM request per 15s per off-route bus
const TIMEOUT_MS = 8000 // 8 seconds

const memoryDriveCache = new Map()
const inFlightDriveRequests = new Map()
const walkStopThrottle = new Map()
const inFlightWalkRequests = new Map()
const offRouteBusThrottle = new Map()
const inFlightOffRouteRequests = new Map()

export function resetRoutingCaches() {
  memoryDriveCache.clear()
  inFlightDriveRequests.clear()
  walkStopThrottle.clear()
  inFlightWalkRequests.clear()
  offRouteBusThrottle.clear()
  inFlightOffRouteRequests.clear()
}

// Simple hash for cache keying
function hashString(str) {
  let hash = 0
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i)
    hash |= 0
  }
  return hash.toString(36)
}

function getCache(key) {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const entry = JSON.parse(raw)
    if (Date.now() - entry.time > CACHE_TTL_MS) {
      localStorage.removeItem(key)
      return null
    }
    return entry.data
  } catch (_) {
    return null
  }
}

function setCache(key, data) {
  try {
    localStorage.setItem(
      key,
      JSON.stringify({
        time: Date.now(),
        data,
      })
    )
  } catch (_) {
    // Quota exceeded or private browsing
  }
}

/**
 * Normalizes coordinate object or array to { lat, lng }
 */
function normalizeCoord(coord) {
  if (!coord) return null
  if (Array.isArray(coord) && coord.length >= 2) {
    const lat = Number(coord[0])
    const lng = Number(coord[1])
    return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null
  }
  const src = coord.stop || coord
  if (src?.lat !== undefined && src?.lng !== undefined) {
    const lat = Number(src.lat)
    const lng = Number(src.lng)
    return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null
  }
  return null
}

function buildCoordKey(waypoints = []) {
  const valid = waypoints.map(normalizeCoord).filter(Boolean)
  const coordStr = valid.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';')
  return {
    valid,
    coordStr,
    cacheKey: `nb_route_drive_${hashString(coordStr)}`,
  }
}

export function toGeoJsonLineString(polyline = []) {
  const normalized = normalizePolylineCoords(polyline)
  return {
    type: 'LineString',
    coordinates: normalized.map(([lat, lng]) => [lng, lat]),
  }
}

function isDegenerateRouteGeometry(coords, waypoints) {
  if (!Array.isArray(coords) || coords.length < 2) return true
  // Real OSRM driving routes across 3+ city stops always have > stopCount + 2 vertices;
  // a previously saved straight-line fallback (e.g. 6 pts for 5 stops) should re-fetch OSRM.
  if (Array.isArray(waypoints) && waypoints.length >= 3 && coords.length <= waypoints.length + 2) {
    return true
  }
  return false
}

/**
 * Synchronous single source of truth for route path:
 * 1) Stored DB `route.geometry` (ignoring degenerate straight-line fallbacks)
 * 2) Memory / localStorage cached OSRM path for the ordered stops
 * 3) Straight-line stops fallback (`isApproximate: true`)
 */
export function getRoutePathSync(route, orderedStops = []) {
  const validWaypoints = (orderedStops || []).map(normalizeCoord).filter(Boolean)
  const stored = normalizePolylineCoords(route?.geometry, validWaypoints)
  if (stored.length >= 2 && !isDegenerateRouteGeometry(stored, validWaypoints)) {
    return {
      polyline: stored,
      isApproximate: false,
      source: 'db',
    }
  }

  if (validWaypoints.length >= 2) {
    const { cacheKey } = buildCoordKey(validWaypoints)
    const memHit = memoryDriveCache.get(cacheKey)
    if (memHit?.polyline?.length >= 2) {
      return { polyline: memHit.polyline, isApproximate: false, source: 'cache' }
    }
    const diskHit = getCache(cacheKey)
    if (diskHit?.polyline?.length >= 2) {
      memoryDriveCache.set(cacheKey, diskHit)
      return { polyline: diskHit.polyline, isApproximate: false, source: 'cache' }
    }
  }

  return {
    polyline: validWaypoints.map((p) => [p.lat, p.lng]),
    isApproximate: true,
    source: 'straight',
  }
}

/**
 * Fetches road-following geometry for a sequence of waypoints (stops in order).
 * @param {Array} waypoints - Array of [lat, lng] or { lat, lng }
 * @param {Object} [options]
 * @param {AbortSignal} [options.signal]
 * @param {boolean} [options.forceRefresh]
 * @returns {Promise<{ polyline: Array<[number, number]>, distanceMeters: number, isApproximate: boolean }>}
 */
export async function fetchDrivingRoute(waypoints = [], { signal, forceRefresh = false } = {}) {
  const { valid, coordStr, cacheKey } = buildCoordKey(waypoints)
  if (valid.length < 2) {
    return {
      polyline: valid.map((p) => [p.lat, p.lng]),
      distanceMeters: 0,
      isApproximate: true,
    }
  }

  if (!forceRefresh) {
    const memCached = memoryDriveCache.get(cacheKey)
    if (memCached?.polyline?.length >= 2) {
      return { ...memCached, isApproximate: false }
    }
    const cached = getCache(cacheKey)
    if (cached?.polyline?.length >= 2) {
      memoryDriveCache.set(cacheKey, cached)
      return { ...cached, isApproximate: false }
    }
  }

  if (inFlightDriveRequests.has(cacheKey) && !forceRefresh) {
    return inFlightDriveRequests.get(cacheKey)
  }

  const runRequest = async () => {
    const url = `${OSRM_DRIVING_URL}/${coordStr}?overview=full&geometries=geojson`
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS)

    try {
      const res = await fetch(url, {
        signal: signal || controller.signal,
      })
      clearTimeout(timeoutId)

      if (!res.ok) throw new Error(`OSRM error: ${res.status}`)
      const json = await res.json()

      if (!json.routes || json.routes.length === 0) {
        throw new Error('No OSRM route found')
      }

      const route = json.routes[0]
      // OSRM returns coordinates as [lng, lat], convert to [lat, lng] for Leaflet
      const polyline = (route.geometry?.coordinates || []).map(([lng, lat]) => [lat, lng])
      if (polyline.length < 2) {
        throw new Error('OSRM returned empty geometry')
      }
      const distanceMeters = Math.round(route.distance || 0)

      const result = { polyline, distanceMeters, isApproximate: false }
      memoryDriveCache.set(cacheKey, result)
      setCache(cacheKey, result)
      return result
    } catch (_) {
      clearTimeout(timeoutId)
      const straightPolyline = valid.map((p) => [p.lat, p.lng])
      let totalKm = 0
      for (let i = 0; i < valid.length - 1; i++) {
        totalKm += haversine(valid[i].lat, valid[i].lng, valid[i + 1].lat, valid[i + 1].lng)
      }
      return {
        polyline: straightPolyline,
        distanceMeters: Math.round(totalKm * 1000),
        isApproximate: true,
      }
    } finally {
      inFlightDriveRequests.delete(cacheKey)
    }
  }

  const promise = runRequest()
  inFlightDriveRequests.set(cacheKey, promise)
  return promise
}

/**
 * Single source of truth for resolving road-following route paths across Live, RouteDetail, Journey & Highlight:
 * 1) Saved `route.geometry` from DB
 * 2) Memory / localStorage / OSRM driving route through ordered stops (auto-saves to DB if admin)
 * 3) Straight-line fallback with `isApproximate: true`
 */
export async function getRoutePath(
  route,
  orderedStops = [],
  { isAdmin = false, persistRouteGeometry = null, forceRefresh = false, signal } = {}
) {
  if (!forceRefresh) {
    const sync = getRoutePathSync(route, orderedStops)
    if (!sync.isApproximate) {
      return sync
    }
  }

  const validWaypoints = (orderedStops || []).map(normalizeCoord).filter(Boolean)
  if (validWaypoints.length < 2) {
    return {
      polyline: validWaypoints.map((p) => [p.lat, p.lng]),
      distanceMeters: 0,
      isApproximate: true,
      source: 'straight',
    }
  }

  const res = await fetchDrivingRoute(validWaypoints, { signal, forceRefresh })
  if (!res.isApproximate && res.polyline?.length >= 2) {
    if (isAdmin && route?.id && typeof persistRouteGeometry === 'function') {
      try {
        await persistRouteGeometry(route.id, toGeoJsonLineString(res.polyline))
      } catch (_) {
        // Non-fatal persistence failure
      }
    }
    return {
      ...res,
      isApproximate: false,
      source: 'osrm',
    }
  }

  return {
    ...res,
    isApproximate: true,
    source: 'straight',
  }
}

/**
 * Computes straight-line x 1.3 walking fallback (4.8 km/h = 80 m/min, rounded up).
 */
export function buildApproximateWalkResult(from, to) {
  const p1 = normalizeCoord(from)
  const p2 = normalizeCoord(to)
  if (!p1 || !p2) return null

  const straightDistKm = haversine(p1.lat, p1.lng, p2.lat, p2.lng)
  const approxMeters = Math.max(0, Math.round(straightDistKm * 1.3 * 1000))
  const approxWalkMin = Math.max(1, Math.ceil(approxMeters / 80))
  const straightMidpoint = [(p1.lat + p2.lat) / 2, (p1.lng + p2.lng) / 2]

  return {
    polyline: [
      [p1.lat, p1.lng],
      [p2.lat, p2.lng],
    ],
    distanceMeters: approxMeters,
    walkMinutes: approxWalkMin,
    isUnder100m: approxMeters < 100,
    midpoint: straightMidpoint,
    isApproximate: true,
  }
}

/**
 * Fetches walking geometry between two points using OSRM foot profile.
 * Throttled to at most 1 request per stop per 30 seconds and cached in localStorage.
 * Falls back to straight-line * 1.3 at 4.8 km/h rounded up (`isApproximate: true`).
 *
 * @param {Object|Array} from
 * @param {Object|Array} to
 * @param {Object} [options]
 * @returns {Promise<{ polyline: Array<[number, number]>, distanceMeters: number, walkMinutes: number, isUnder100m: boolean, isApproximate: boolean, midpoint: [number, number] } | null>}
 */
export async function fetchWalkingRoute(from, to, { signal, stopId = null } = {}) {
  const p1 = normalizeCoord(from)
  const p2 = normalizeCoord(to)

  if (!p1 || !p2) {
    return null
  }

  const fallbackResult = buildApproximateWalkResult(p1, p2)
  const coordStr = `${p1.lng.toFixed(6)},${p1.lat.toFixed(6)};${p2.lng.toFixed(6)},${p2.lat.toFixed(6)}`
  const cacheKey = `nb_route_walk_${hashString(coordStr)}`
  const stopKey = stopId ? `stop_${stopId}` : `pt_${p2.lat.toFixed(5)}_${p2.lng.toFixed(5)}`

  const cached = getCache(cacheKey)
  if (cached) {
    return {
      ...cached,
      isUnder100m: cached.distanceMeters < 100,
      isApproximate: false,
    }
  }

  // Enforce at most 1 OSRM request per stop per 30s
  const throttled = walkStopThrottle.get(stopKey)
  if (throttled && Date.now() - throttled.time < WALK_THROTTLE_MS) {
    const movedKm = haversine(p1.lat, p1.lng, throttled.fromLat, throttled.fromLng)
    if (movedKm < 0.15 && throttled.data && !throttled.data.isApproximate) {
      return throttled.data
    }
    if (throttled.data?.isApproximate || movedKm >= 0.15) {
      return fallbackResult
    }
  }

  if (inFlightWalkRequests.has(cacheKey)) {
    return inFlightWalkRequests.get(cacheKey)
  }

  const runWalk = async () => {
    const url = `${OSRM_WALKING_URL}/${coordStr}?overview=full&geometries=geojson`
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS)

    try {
      const res = await fetch(url, {
        signal: signal || controller.signal,
      })
      clearTimeout(timeoutId)

      if (!res.ok) throw new Error(`OSRM walk error: ${res.status}`)
      const json = await res.json()

      if (!json.routes || json.routes.length === 0) {
        throw new Error('No OSRM walk route found')
      }

      const route = json.routes[0]
      const polyline = (route.geometry?.coordinates || []).map(([lng, lat]) => [lat, lng])
      const distanceMeters = Math.max(0, Math.round(route.distance || fallbackResult.distanceMeters))
      const walkMinutes = Math.max(1, Math.ceil(distanceMeters / 80)) // 4.8 km/h = 80 m/min
      const midIdx = Math.floor(polyline.length / 2)
      const midpoint = polyline[midIdx] || fallbackResult.midpoint

      const result = {
        polyline: polyline.length >= 2 ? polyline : fallbackResult.polyline,
        distanceMeters,
        walkMinutes,
        isUnder100m: distanceMeters < 100,
        midpoint,
        isApproximate: false,
      }

      setCache(cacheKey, result)
      walkStopThrottle.set(stopKey, {
        time: Date.now(),
        data: result,
        fromLat: p1.lat,
        fromLng: p1.lng,
      })
      return result
    } catch (_) {
      clearTimeout(timeoutId)
      walkStopThrottle.set(stopKey, {
        time: Date.now(),
        data: fallbackResult,
        fromLat: p1.lat,
        fromLng: p1.lng,
      })
      return fallbackResult
    } finally {
      inFlightWalkRequests.delete(cacheKey)
    }
  }

  const promise = runWalk()
  inFlightWalkRequests.set(cacheKey, promise)
  return promise
}

/**
 * Snaps a coordinate to the nearest road using OSRM nearest API.
 * @param {number} lat
 * @param {number} lng
 * @returns {Promise<{ lat: number, lng: number, name: string, distanceMeters: number } | null>}
 */
export async function snapToRoad(lat, lng) {
  const pLat = Number(lat)
  const pLng = Number(lng)
  if (Number.isNaN(pLat) || Number.isNaN(pLng)) return null

  const url = `${OSRM_NEAREST_URL}/${pLng.toFixed(6)},${pLat.toFixed(6)}`
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS)

  try {
    const res = await fetch(url, { signal: controller.signal })
    clearTimeout(timeoutId)
    if (!res.ok) throw new Error(`OSRM nearest status: ${res.status}`)
    const json = await res.json()

    if (json.waypoints && json.waypoints.length > 0) {
      const wp = json.waypoints[0]
      return {
        lat: wp.location[1],
        lng: wp.location[0],
        name: wp.name || '',
        distanceMeters: Math.round(wp.distance || 0),
      }
    }
    return null
  } catch (err) {
    clearTimeout(timeoutId)
    console.warn('Failed to snap to road:', err)
    return null
  }
}

/**
 * Builds fallback approximate ETA for an off-route bus using straight-line x 1.4 / clampedSpeedKmh.
 */
export function buildOffRouteFallbackEta(busPos, targetStopPos, speedKmh = 20) {
  const b = normalizeCoord(busPos)
  const s = normalizeCoord(targetStopPos)
  if (!b || !s) return null

  const clampedSpeed = Math.max(8, Math.min(30, Number(speedKmh) || 20))
  const approxDistKm = Math.round(haversine(b.lat, b.lng, s.lat, s.lng) * 1.4 * 100) / 100
  const etaMinutes = Math.max(1, Math.round((approxDistKm / clampedSpeed) * 60))

  return {
    distanceKm: approxDistKm,
    etaMinutes,
    isApproximate: true,
    source: 'fallback',
  }
}

/**
 * Fetches OSRM driving ETA from a raw off-route bus position to a target stop.
 * Throttled to at most 1 request per 15 seconds per bus and cached.
 * Always marks `isApproximate: true` while bus is off route.
 */
export async function fetchOffRouteEtaDriving(
  busPos,
  targetStopPos,
  { tripId = 'bus', stopId = 'stop', speedKmh = 20, signal } = {}
) {
  const b = normalizeCoord(busPos)
  const s = normalizeCoord(targetStopPos)
  if (!b || !s) return null

  const fallback = buildOffRouteFallbackEta(b, s, speedKmh)
  const busKey = `${tripId}:${stopId}`
  const coordStr = `${b.lng.toFixed(6)},${b.lat.toFixed(6)};${s.lng.toFixed(6)},${s.lat.toFixed(6)}`
  const cacheKey = `nb_offroute_drive_${hashString(coordStr)}`

  const clampedSpeed = Math.max(8, Math.min(30, Number(speedKmh) || 20))

  const cached = getCache(cacheKey)
  if (cached && Number.isFinite(cached.distanceKm)) {
    return {
      distanceKm: cached.distanceKm,
      etaMinutes: Math.max(1, Math.round((cached.distanceKm / clampedSpeed) * 60)),
      isApproximate: true,
      source: 'cache',
    }
  }

  const throttled = offRouteBusThrottle.get(busKey)
  if (throttled && Date.now() - throttled.time < OFF_ROUTE_THROTTLE_MS) {
    const movedKm = haversine(b.lat, b.lng, throttled.fromLat, throttled.fromLng)
    if (movedKm < 0.3 && throttled.distanceKm != null) {
      return {
        distanceKm: throttled.distanceKm,
        etaMinutes: Math.max(1, Math.round((throttled.distanceKm / clampedSpeed) * 60)),
        isApproximate: true,
        source: throttled.source || 'throttle',
      }
    }
    return fallback
  }

  if (inFlightOffRouteRequests.has(cacheKey)) {
    return inFlightOffRouteRequests.get(cacheKey)
  }

  const runReq = async () => {
    const url = `${OSRM_DRIVING_URL}/${coordStr}?overview=false`
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS)

    try {
      const res = await fetch(url, { signal: signal || controller.signal })
      clearTimeout(timeoutId)
      if (!res.ok) throw new Error(`OSRM off-route error: ${res.status}`)
      const json = await res.json()
      const route = json?.routes?.[0]
      if (!route || !Number.isFinite(Number(route.distance))) {
        throw new Error('No OSRM off-route distance')
      }

      const distanceKm = Math.round((Number(route.distance) / 1000) * 100) / 100
      const etaMinutes = Math.max(1, Math.round((distanceKm / clampedSpeed) * 60))
      const entry = { distanceKm, etaMinutes, isApproximate: true, source: 'osrm' }

      setCache(cacheKey, { distanceKm })
      offRouteBusThrottle.set(busKey, {
        time: Date.now(),
        distanceKm,
        source: 'osrm',
        fromLat: b.lat,
        fromLng: b.lng,
      })
      return entry
    } catch (_) {
      clearTimeout(timeoutId)
      offRouteBusThrottle.set(busKey, {
        time: Date.now(),
        distanceKm: fallback.distanceKm,
        source: 'fallback',
        fromLat: b.lat,
        fromLng: b.lng,
      })
      return fallback
    } finally {
      inFlightOffRouteRequests.delete(cacheKey)
    }
  }

  const promise = runReq()
  inFlightOffRouteRequests.set(cacheKey, promise)
  return promise
}
