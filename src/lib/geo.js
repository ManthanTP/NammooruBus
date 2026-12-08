/**
 * Geographic calculations and polyline projection utilities.
 */

const EARTH_RADIUS_KM = 6371

/**
 * Calculates great-circle distance between two points on Earth using Haversine formula.
 * @param {number} lat1
 * @param {number} lon1
 * @param {number} lat2
 * @param {number} lon2
 * @returns {number} Distance in kilometers
 */
export function haversine(lat1, lon1, lat2, lon2) {
  const nLat1 = Number(lat1)
  const nLon1 = Number(lon1)
  const nLat2 = Number(lat2)
  const nLon2 = Number(lon2)

  if (
    Number.isNaN(nLat1) ||
    Number.isNaN(nLon1) ||
    Number.isNaN(nLat2) ||
    Number.isNaN(nLon2) ||
    !Number.isFinite(nLat1) ||
    !Number.isFinite(nLon1) ||
    !Number.isFinite(nLat2) ||
    !Number.isFinite(nLon2)
  ) {
    return 0
  }

  if (nLat1 === nLat2 && nLon1 === nLon2) return 0

  const toRad = (x) => (x * Math.PI) / 180
  const dLat = toRad(nLat2 - nLat1)
  const dLon = toRad(nLon2 - nLon1)
  const rLat1 = toRad(nLat1)
  const rLat2 = toRad(nLat2)

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(rLat1) * Math.cos(rLat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2)
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
  return EARTH_RADIUS_KM * c
}

/**
 * Projects a point onto a line segment [a, b].
 * Returns the closest point on segment and projection scalar t in [0, 1].
 */
export function projectPointOnSegment(p, a, b) {
  const dx = b.lng - a.lng
  const dy = b.lat - a.lat

  if (dx === 0 && dy === 0) {
    return { lat: a.lat, lng: a.lng, t: 0 }
  }

  // Linear projection on Euclidean approximation (suitable for city distances)
  const t = Math.max(0, Math.min(1, ((p.lng - a.lng) * dx + (p.lat - a.lat) * dy) / (dx * dx + dy * dy)))
  return {
    lat: a.lat + t * dy,
    lng: a.lng + t * dx,
    t,
  }
}

/**
 * Projects a point onto a polyline of { lat, lng } points.
 * Returns closest point, segment index, distance to polyline in km, and km along route.
 * @param {{lat: number, lng: number}} point
 * @param {Array<{lat: number, lng: number}>} polyline
 */
export function projectPointOnPolyline(point, polyline) {
  if (!polyline || polyline.length === 0) {
    return { point: null, segmentIndex: -1, distKm: Infinity, kmAlongRoute: 0 }
  }
  if (polyline.length === 1) {
    const d = haversine(point.lat, point.lng, polyline[0].lat, polyline[0].lng)
    return { point: polyline[0], segmentIndex: 0, distKm: d, kmAlongRoute: 0 }
  }

  let minDistance = Infinity
  let closestPoint = null
  let bestSegment = 0
  let kmBeforeBest = 0
  let cumulativeDist = 0

  for (let i = 0; i < polyline.length - 1; i++) {
    const p1 = polyline[i]
    const p2 = polyline[i + 1]
    const segLen = haversine(p1.lat, p1.lng, p2.lat, p2.lng)

    const projected = projectPointOnSegment(point, p1, p2)
    const dist = haversine(point.lat, point.lng, projected.lat, projected.lng)

    if (dist < minDistance) {
      minDistance = dist
      closestPoint = projected
      bestSegment = i
      kmBeforeBest = cumulativeDist + projected.t * segLen
    }

    cumulativeDist += segLen
  }

  return {
    point: closestPoint,
    segmentIndex: bestSegment,
    distKm: minDistance,
    kmAlongRoute: kmBeforeBest,
  }
}

/**
 * Calculates cumulative distance in km from route start up to stopIndex.
 * @param {Array<{dist_km: number}>} orderedRouteStops
 * @param {number} stopIndex
 * @returns {number}
 */
export function kmAlongRoute(orderedRouteStops, stopIndex) {
  if (!orderedRouteStops || stopIndex <= 0) return 0
  const limit = Math.min(stopIndex, orderedRouteStops.length - 1)
  let total = 0
  for (let i = 1; i <= limit; i++) {
    total += Number(orderedRouteStops[i].dist_km || 0)
  }
  return total
}

/**
 * Normalizes a route geometry (array of [lat, lng], [{lat, lng}], or GeoJSON LineString)
 * into an array of [lat, lng] numeric pairs.
 */
export function normalizePolylineCoords(geometry) {
  if (!geometry) return []
  let raw = geometry
  if (geometry?.coordinates && Array.isArray(geometry.coordinates)) {
    raw = geometry.coordinates.map(([lng, lat]) => [lat, lng])
  }
  if (!Array.isArray(raw)) return []
  return raw
    .map((pt) => {
      if (Array.isArray(pt) && pt.length >= 2) {
        const lat = Number(pt[0])
        const lng = Number(pt[1])
        return Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : null
      }
      if (pt && typeof pt === 'object') {
        const lat = Number(pt.lat)
        const lng = Number(pt.lng)
        return Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : null
      }
      return null
    })
    .filter(Boolean)
}

/**
 * Splits a route polyline ([lat, lng][]) at the nearest point to `point`,
 * oriented along travel `direction` (0 = forward, 1 = reverse).
 * Returns { coveredPath, remainingPath, projectedPoint, segmentIndex, kmAlongRoute, totalKm }.
 */
export function splitPolylineAtPoint(geometry, point, direction = 0) {
  const coords = normalizePolylineCoords(geometry)
  if (coords.length < 2) {
    return {
      coveredPath: [],
      remainingPath: coords,
      projectedPoint: coords[0] || null,
      segmentIndex: 0,
      kmAlongRoute: 0,
      totalKm: 0,
    }
  }

  const directed = direction === 1 ? [...coords].reverse() : coords
  const pLat = Number(point?.lat)
  const pLng = Number(point?.lng)
  if (!Number.isFinite(pLat) || !Number.isFinite(pLng)) {
    return {
      coveredPath: [],
      remainingPath: directed,
      projectedPoint: directed[0],
      segmentIndex: 0,
      kmAlongRoute: 0,
      totalKm: 0,
    }
  }

  const objLine = directed.map(([lat, lng]) => ({ lat, lng }))
  const proj = projectPointOnPolyline({ lat: pLat, lng: pLng }, objLine)
  const segIdx = Math.max(0, Math.min(directed.length - 2, proj.segmentIndex))
  const splitCoord = proj.point ? [proj.point.lat, proj.point.lng] : directed[segIdx]

  let totalKm = 0
  for (let i = 0; i < directed.length - 1; i++) {
    totalKm += haversine(directed[i][0], directed[i][1], directed[i + 1][0], directed[i + 1][1])
  }

  const coveredPath = [...directed.slice(0, segIdx + 1), splitCoord]
  const remainingPath = [splitCoord, ...directed.slice(segIdx + 1)]

  return {
    coveredPath,
    remainingPath,
    projectedPoint: splitCoord,
    segmentIndex: segIdx,
    kmAlongRoute: Number.isFinite(proj.kmAlongRoute) ? proj.kmAlongRoute : 0,
    totalKm: Number.isFinite(totalKm) ? totalKm : 0,
  }
}

/**
 * Computes walking time at 4.8 km/h (80 m/min), rounded up.
 * Returns { distanceMeters, walkMinutes, isUnder100m }.
 */
export function computeWalkTime(fromPos, toPos) {
  const fLat = Number(fromPos?.lat)
  const fLng = Number(fromPos?.lng)
  const tLat = Number(toPos?.lat)
  const tLng = Number(toPos?.lng)
  if (![fLat, fLng, tLat, tLng].every(Number.isFinite)) {
    return null
  }
  const distKm = haversine(fLat, fLng, tLat, tLng)
  const distanceMeters = Math.max(0, Math.round(distKm * 1000))
  const walkMinutes = Math.max(1, Math.ceil(distanceMeters / 80))
  return {
    distanceMeters,
    walkMinutes,
    isUnder100m: distanceMeters < 100,
  }
}
