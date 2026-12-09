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
 * Normalizes a route geometry (array of [lat, lng], [lng, lat], [{lat, lng}], or GeoJSON LineString)
 * into an array of [lat, lng] numeric pairs.
 * Optionally uses referencePoints ([{lat, lng}] or [[lat, lng]]) to detect inverted [lng, lat] arrays.
 */
export function normalizePolylineCoords(geometry, referencePoints = null) {
  if (!geometry) return []
  let raw = geometry
  let isExplicitLngLat = false

  if (geometry?.coordinates && Array.isArray(geometry.coordinates)) {
    raw = geometry.coordinates
    isExplicitLngLat = true
  } else if (typeof geometry === 'string') {
    try {
      const parsed = JSON.parse(geometry)
      return normalizePolylineCoords(parsed, referencePoints)
    } catch (_) {
      return []
    }
  }

  if (!Array.isArray(raw)) return []

  const firstRef = Array.isArray(referencePoints) && referencePoints.length > 0
    ? (() => {
        const r = referencePoints[0]
        if (Array.isArray(r) && r.length >= 2) return { lat: Number(r[0]), lng: Number(r[1]) }
        if (r?.stop?.lat != null && r?.stop?.lng != null) return { lat: Number(r.stop.lat), lng: Number(r.stop.lng) }
        if (r?.lat != null && r?.lng != null) return { lat: Number(r.lat), lng: Number(r.lng) }
        return null
      })()
    : null

  // Detect array-wide [lng, lat] swap if not explicitly GeoJSON
  let shouldSwapPairs = isExplicitLngLat
  if (!isExplicitLngLat && raw.length > 0 && Array.isArray(raw[0]) && raw[0].length >= 2) {
    const a = Number(raw[0][0])
    const b = Number(raw[0][1])
    if (Number.isFinite(a) && Number.isFinite(b)) {
      if (Math.abs(a) > 90 && Math.abs(b) <= 90) {
        shouldSwapPairs = true
      } else if (firstRef && Number.isFinite(firstRef.lat) && Number.isFinite(firstRef.lng)) {
        const dAsLatLng = haversine(a, b, firstRef.lat, firstRef.lng)
        const dAsLngLat = haversine(b, a, firstRef.lat, firstRef.lng)
        if (dAsLngLat + 1 < dAsLatLng) {
          shouldSwapPairs = true
        }
      } else if (a >= 65 && a <= 98 && b >= 6 && b <= 38) {
        // Hubballi / India coordinate range safeguard: lng ~ 75, lat ~ 15
        shouldSwapPairs = true
      }
    }
  }

  return raw
    .map((pt) => {
      if (Array.isArray(pt) && pt.length >= 2) {
        const a = Number(pt[0])
        const b = Number(pt[1])
        const lat = shouldSwapPairs ? b : a
        const lng = shouldSwapPairs ? a : b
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
 * Snaps a single point onto the nearest vertex/segment of a polyline ([lat, lng][]).
 */
export function snapPointToPath(point, polylineCoords = []) {
  const lat = Number(point?.lat ?? (Array.isArray(point) ? point[0] : NaN))
  const lng = Number(point?.lng ?? (Array.isArray(point) ? point[1] : NaN))
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null

  const coords = normalizePolylineCoords(polylineCoords)
  if (coords.length < 2) {
    return { lat, lng, distKm: 0, snapDistMeters: 0, kmAlongRoute: 0, segmentIndex: 0 }
  }

  const objLine = coords.map(([pLat, pLng]) => ({ lat: pLat, lng: pLng }))
  const proj = projectPointOnPolyline({ lat, lng }, objLine)
  const distKm = Number.isFinite(proj.distKm) ? proj.distKm : 0
  return {
    lat: proj.point ? proj.point.lat : lat,
    lng: proj.point ? proj.point.lng : lng,
    distKm,
    snapDistMeters: Math.round(distKm * 1000),
    kmAlongRoute: Number.isFinite(proj.kmAlongRoute) ? proj.kmAlongRoute : 0,
    segmentIndex: proj.segmentIndex || 0,
  }
}

/**
 * Snaps ordered stops onto the road path for map marker rendering without mutating DB stop coordinates.
 */
export function snapStopsToPath(orderedStops = [], polylineCoords = []) {
  const coords = normalizePolylineCoords(polylineCoords)
  return (orderedStops || []).map((item) => {
    const rawStop = item?.stop || item
    const lat = Number(rawStop?.lat)
    const lng = Number(rawStop?.lng)
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || coords.length < 2) {
      return {
        ...item,
        snappedLat: Number.isFinite(lat) ? lat : null,
        snappedLng: Number.isFinite(lng) ? lng : null,
        snapDistMeters: 0,
        kmAlongPath: 0,
      }
    }
    const snapped = snapPointToPath({ lat, lng }, coords)
    return {
      ...item,
      snappedLat: snapped?.lat ?? lat,
      snappedLng: snapped?.lng ?? lng,
      snapDistMeters: snapped?.snapDistMeters ?? 0,
      kmAlongPath: snapped?.kmAlongRoute ?? 0,
    }
  })
}

/**
 * Snaps a live bus marker to the route path when within `maxMeters` (default 60m),
 * and computes covered/remaining polyline split along travel `direction` from the snapped projection.
 */
export function snapBusToPath(busPos, polylineCoords = [], maxMeters = 60, direction = 0) {
  const bLat = Number(busPos?.lat)
  const bLng = Number(busPos?.lng)
  if (!Number.isFinite(bLat) || !Number.isFinite(bLng)) return null

  const coords = normalizePolylineCoords(polylineCoords)
  if (coords.length < 2) {
    return {
      displayLat: bLat,
      displayLng: bLng,
      projectedLat: bLat,
      projectedLng: bLng,
      isSnapped: false,
      snapDistMeters: null,
      coveredPath: [],
      remainingPath: coords,
      kmAlongRoute: 0,
      totalKm: 0,
    }
  }

  const split = splitPolylineAtPoint(coords, { lat: bLat, lng: bLng }, direction)
  const projLat = split.projectedPoint?.[0] ?? bLat
  const projLng = split.projectedPoint?.[1] ?? bLng
  const snapDistKm = haversine(bLat, bLng, projLat, projLng)
  const snapDistMeters = Math.round(snapDistKm * 1000)
  const isSnapped = snapDistMeters <= maxMeters

  return {
    displayLat: isSnapped ? projLat : bLat,
    displayLng: isSnapped ? projLng : bLng,
    projectedLat: projLat,
    projectedLng: projLng,
    isSnapped,
    snapDistMeters,
    coveredPath: split.coveredPath,
    remainingPath: split.remainingPath,
    kmAlongRoute: split.kmAlongRoute,
    totalKm: split.totalKm,
  }
}

/**
 * Samples evenly spaced interior arrow coordinates + compass bearings along a polyline ([lat, lng][]).
 */
export function sampleRouteArrows(polylineCoords = [], maxArrows = 5) {
  const coords = normalizePolylineCoords(polylineCoords)
  if (coords.length < 2 || maxArrows <= 0) return []

  const cumDist = [0]
  let totalKm = 0
  for (let i = 0; i < coords.length - 1; i++) {
    totalKm += haversine(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1])
    cumDist.push(totalKm)
  }
  if (totalKm < 0.08) return []

  const arrows = []
  const count = Math.min(maxArrows, Math.max(1, Math.floor(totalKm / 0.35)))
  for (let k = 1; k <= count; k++) {
    const targetKm = (totalKm * k) / (count + 1)
    let segIdx = 0
    while (segIdx < coords.length - 2 && cumDist[segIdx + 1] < targetKm) {
      segIdx++
    }
    const p1 = coords[segIdx]
    const p2 = coords[segIdx + 1]
    const segLen = cumDist[segIdx + 1] - cumDist[segIdx]
    const t = segLen > 0 ? Math.max(0, Math.min(1, (targetKm - cumDist[segIdx]) / segLen)) : 0
    const lat = p1[0] + (p2[0] - p1[0]) * t
    const lng = p1[1] + (p2[1] - p1[1]) * t

    // Compass bearing in degrees (0 = North, 90 = East)
    const dLat = p2[0] - p1[0]
    const dLng = (p2[1] - p1[1]) * Math.cos((lat * Math.PI) / 180)
    const bearing = ((Math.atan2(dLng, dLat) * 180) / Math.PI + 360) % 360
    if (Number.isFinite(lat) && Number.isFinite(lng) && Number.isFinite(bearing)) {
      arrows.push({ lat, lng, bearing: Math.round(bearing) })
    }
  }
  return arrows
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
 * Splits a route polyline ([lat, lng][]) at a monotonic distance `targetKm` along travel `direction`.
 * Used so off-route buses keep their last on-route split without jumping to another segment.
 */
export function splitPolylineAtKm(geometry, targetKm = 0, direction = 0) {
  const coords = normalizePolylineCoords(geometry)
  if (coords.length < 2) {
    return {
      coveredPath: [],
      remainingPath: coords,
      splitPoint: coords[0] || null,
      totalKm: 0,
    }
  }

  const directed = direction === 1 ? [...coords].reverse() : coords
  const cum = [0]
  let totalKm = 0
  for (let i = 0; i < directed.length - 1; i++) {
    totalKm += haversine(directed[i][0], directed[i][1], directed[i + 1][0], directed[i + 1][1])
    cum.push(totalKm)
  }

  const clampedKm = Math.max(0, Math.min(totalKm, Number(targetKm) || 0))
  if (clampedKm <= 0) {
    return {
      coveredPath: [],
      remainingPath: directed,
      splitPoint: directed[0],
      totalKm,
    }
  }
  if (clampedKm >= totalKm) {
    return {
      coveredPath: directed,
      remainingPath: [],
      splitPoint: directed[directed.length - 1],
      totalKm,
    }
  }

  let segIdx = 0
  while (segIdx < directed.length - 2 && cum[segIdx + 1] < clampedKm) {
    segIdx++
  }

  const segLen = cum[segIdx + 1] - cum[segIdx]
  const t = segLen > 0 ? Math.max(0, Math.min(1, (clampedKm - cum[segIdx]) / segLen)) : 0
  const p1 = directed[segIdx]
  const p2 = directed[segIdx + 1]
  const splitPoint = [
    p1[0] + (p2[0] - p1[0]) * t,
    p1[1] + (p2[1] - p1[1]) * t,
  ]

  return {
    coveredPath: [...directed.slice(0, segIdx + 1), splitPoint],
    remainingPath: [splitPoint, ...directed.slice(segIdx + 1)],
    splitPoint,
    totalKm,
  }
}

/**
 * Computes walking time at 4.8 km/h (80 m/min), rounded up.
 * Returns { distanceMeters, walkMinutes, isUnder100m, isApproximate }.
 */
export function computeWalkTime(fromPos, toPos, { approximateMultiplier = 1, isApproximate = false } = {}) {
  const fLat = Number(fromPos?.lat)
  const fLng = Number(fromPos?.lng)
  const tLat = Number(toPos?.lat)
  const tLng = Number(toPos?.lng)
  if (![fLat, fLng, tLat, tLng].every(Number.isFinite)) {
    return null
  }
  const mult = Number.isFinite(Number(approximateMultiplier)) && Number(approximateMultiplier) > 0
    ? Number(approximateMultiplier)
    : 1
  const distKm = haversine(fLat, fLng, tLat, tLng) * mult
  const distanceMeters = Math.max(0, Math.round(distKm * 1000))
  const walkMinutes = Math.max(1, Math.ceil(distanceMeters / 80))
  return {
    distanceMeters,
    walkMinutes,
    isUnder100m: distanceMeters < 100,
    isApproximate: Boolean(isApproximate || mult !== 1),
  }
}
