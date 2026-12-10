/**
 * Stateful Route Progress Tracker, Off-Route Hysteresis, Sticky Stop Statuses,
 * and Direction / Terminus State Machine.
 */

import { haversine, normalizePolylineCoords, projectPointOnSegment } from './geo'

export const WINDOW_BEHIND_KM = 0.2 // 200m behind last known progress
export const WINDOW_AHEAD_KM = 2.0 // 2 km ahead of last known progress
export const BACKWARD_TOLERANCE_KM = 0.03 // 30m GPS noise tolerance
export const MAX_PLAUSIBLE_SPEED_KMH = 80 // Impossible jump guard
export const OFF_ROUTE_ENTER_M = 100 // > 100m for 3 updates or 45s -> OFF_ROUTE
export const OFF_ROUTE_EXIT_M = 50 // <= 50m for 3 updates -> ON_ROUTE (REJOINED)
export const OFF_ROUTE_CONSECUTIVE = 3
export const OFF_ROUTE_DURATION_MS = 45000 // 45s
export const STOP_PASSED_BEYOND_KM = 0.03 // 30m beyond stop along route
export const STOP_VISIT_RADIUS_KM = 0.04 // came within 40m of stop
export const STOP_DEPART_RADIUS_KM = 0.05 // and moved past 50m
export const OFF_ROUTE_STOP_PASS_KM = 0.06 // 60m while off route marks stop passed
export const TERMINUS_ARRIVAL_KM = 0.06 // 60m from terminus or within 40m of end km

/**
 * Checks if `stopPos` lies strictly behind the bus's recent travel vector (> ~105 degrees).
 */
export function isStopBehindTravelDirection(busPos, recentPositions = [], stopPos = null) {
  if (!busPos || !stopPos || !Array.isArray(recentPositions) || recentPositions.length < 2) {
    return false
  }
  const first = recentPositions[0]
  const last = recentPositions[recentPositions.length - 1]
  const moveKm = haversine(first.lat, first.lng, last.lat, last.lng)
  if (moveKm < 0.025) return false // need >= 25m of movement for reliable bearing

  const cosLat = Math.cos((Number(busPos.lat) * Math.PI) / 180)
  const vLat = Number(last.lat) - Number(first.lat)
  const vLng = (Number(last.lng) - Number(first.lng)) * cosLat
  const vLen = Math.hypot(vLat, vLng)

  const sLat = Number(stopPos.lat) - Number(busPos.lat)
  const sLng = (Number(stopPos.lng) - Number(busPos.lng)) * cosLat
  const sLen = Math.hypot(sLat, sLng)
  if (vLen === 0 || sLen === 0) return false

  const cosAngle = (vLat * sLat + vLng * sLng) / (vLen * sLen)
  return cosAngle < -0.25
}

/**
 * Finds the nearest point along the directed saved route ahead of `lastOnRouteKm`
 * where an off-route bus can rejoin the route, plus the remaining saved polyline segment.
 */
export function findRejoinPointOnRoute(
  busPos,
  routeGeometry = null,
  lastOnRouteKm = 0,
  direction = 0,
  maxAheadKm = 6.0
) {
  const bLat = Number(busPos?.lat)
  const bLng = Number(busPos?.lng)
  if (!Number.isFinite(bLat) || !Number.isFinite(bLng)) return null

  const directedGeom = normalizePolylineCoords(routeGeometry, [{ lat: bLat, lng: bLng }])
  if (directedGeom.length < 2) return null
  const orderedCoords = direction === 1 ? [...directedGeom].reverse() : directedGeom

  const cum = [0]
  let totalKm = 0
  for (let i = 0; i < orderedCoords.length - 1; i++) {
    totalKm += haversine(
      orderedCoords[i][0],
      orderedCoords[i][1],
      orderedCoords[i + 1][0],
      orderedCoords[i + 1][1]
    )
    cum.push(totalKm)
  }

  const startSearchKm = Math.max(0, (Number(lastOnRouteKm) || 0) + 0.05)
  if (startSearchKm >= totalKm) return null
  const endSearchKm = Math.min(totalKm, startSearchKm + maxAheadKm)

  const proj = projectPointWindowed({ lat: bLat, lng: bLng }, orderedCoords, cum, startSearchKm, endSearchKm)
  if (!proj?.point) return null

  return {
    lat: proj.point[0],
    lng: proj.point[1],
    kmAlongRoute: proj.kmAlongRoute,
    distFromBusKm: proj.distKm,
    orderedCoords,
    cumKm: cum,
    totalKm,
  }
}

export function getOrderedStops(routeStops = [], direction = 0) {
  const sorted = [...(routeStops || [])]
    .filter((rs) => {
      const s = rs?.stop || rs
      return Number.isFinite(Number(s?.lat)) && Number.isFinite(Number(s?.lng))
    })
    .sort((a, b) => (a.seq ?? a.stop_sequence ?? 0) - (b.seq ?? b.stop_sequence ?? 0))
  return direction === 1 ? sorted.reverse() : sorted
}

/**
 * Projects `point` onto directed polyline segments whose cumulative range overlaps [minKm, maxKm].
 * Falls back to full polyline only when bounds are null or no segment overlaps the window.
 */
export function projectPointWindowed(point, directedCoords = [], cumKm = [], minKm = null, maxKm = null) {
  if (!directedCoords || directedCoords.length === 0) {
    return { point: null, segmentIndex: 0, distKm: Infinity, kmAlongRoute: 0 }
  }
  if (directedCoords.length === 1) {
    const d = haversine(point.lat, point.lng, directedCoords[0][0], directedCoords[0][1])
    return {
      point: [directedCoords[0][0], directedCoords[0][1]],
      segmentIndex: 0,
      distKm: d,
      kmAlongRoute: 0,
    }
  }

  const scanRange = (useWindow) => {
    let minDist = Infinity
    let closestPoint = null
    let bestSegment = 0
    let bestKmAlong = 0
    let matchedAny = false

    for (let i = 0; i < directedCoords.length - 1; i++) {
      const segStartKm = cumKm[i] ?? 0
      const segEndKm = cumKm[i + 1] ?? segStartKm
      if (useWindow && minKm != null && maxKm != null) {
        if (segEndKm < minKm || segStartKm > maxKm) continue
      }
      matchedAny = true

      const a = { lat: directedCoords[i][0], lng: directedCoords[i][1] }
      const b = { lat: directedCoords[i + 1][0], lng: directedCoords[i + 1][1] }
      const segLen = Math.max(0, segEndKm - segStartKm)
      const proj = projectPointOnSegment(point, a, b)
      const dist = haversine(point.lat, point.lng, proj.lat, proj.lng)

      if (dist < minDist) {
        minDist = dist
        closestPoint = [proj.lat, proj.lng]
        bestSegment = i
        bestKmAlong = segStartKm + proj.t * segLen
      }
    }

    return matchedAny
      ? { point: closestPoint, segmentIndex: bestSegment, distKm: minDist, kmAlongRoute: bestKmAlong }
      : null
  }

  const windowed = minKm != null && maxKm != null ? scanRange(true) : null
  if (windowed) return windowed
  return scanRange(false) || { point: directedCoords[0], segmentIndex: 0, distKm: Infinity, kmAlongRoute: 0 }
}

/**
 * Builds directed coordinates, cumulative km array, and monotonically increasing stop distances.
 */
export function buildDirectedRouteData(routeGeometry = null, routeStops = [], direction = 0) {
  const directedStops = getOrderedStops(routeStops, direction)
  const stopCoords = directedStops.map((rs) => {
    const s = rs.stop || rs
    return [Number(s.lat), Number(s.lng)]
  })

  const normalizedGeom = normalizePolylineCoords(routeGeometry, stopCoords)
  const directedCoords =
    normalizedGeom.length >= 2
      ? (direction === 1 ? [...normalizedGeom].reverse() : normalizedGeom)
      : stopCoords

  const cumKm = [0]
  let totalKm = 0
  for (let i = 0; i < directedCoords.length - 1; i++) {
    totalKm += haversine(
      directedCoords[i][0],
      directedCoords[i][1],
      directedCoords[i + 1][0],
      directedCoords[i + 1][1]
    )
    cumKm.push(totalKm)
  }

  let prevStopKm = 0
  const stopDistancesKm = directedStops.map((rs, idx) => {
    if (idx === 0) return 0
    const s = rs.stop || rs
    const proj = projectPointWindowed(
      { lat: Number(s.lat), lng: Number(s.lng) },
      directedCoords,
      cumKm,
      Math.max(0, prevStopKm - 0.05),
      totalKm
    )
    const km = Number.isFinite(proj.kmAlongRoute) ? Math.max(prevStopKm, proj.kmAlongRoute) : prevStopKm
    prevStopKm = km
    return km
  })

  return {
    directedStops,
    directedCoords,
    cumKm,
    totalKm,
    stopDistancesKm,
  }
}

export function createInitialTripTrackerState(tripId, direction = 0) {
  return {
    tripId: tripId || null,
    direction: Number(direction) === 1 ? 1 : 0,
    lastOnRouteKm: null,
    lastProjectedPoint: null,
    lastAcceptedAtMs: null,
    lastSampleAtMs: null,
    isPositionSuspect: false,
    pendingSuspectKm: null,
    pendingSuspectAtMs: null,
    routeState: 'ON_ROUTE', // 'ON_ROUTE' | 'OFF_ROUTE'
    wasRejoined: false,
    farCount: 0,
    farSinceMs: null,
    nearCount: 0,
    offRouteSinceMs: null,
    maxOffRouteMeters: 0,
    distFromRouteMeters: 0,
    recentRawPositions: [],
    reachedTerminus: false,
    passedStopIds: [],
    minDistToStopKm: {},
    stopStatuses: [],
    nextStopIndex: 0,
    nextStop: null,
    progressPercent: 0,
  }
}

/**
 * Advances tracker state by one GPS sample using windowed progress, monotonicity,
 * impossible-jump filtering (80 km/h), off-route hysteresis, sticky stop state machine,
 * and direction-change turnaround reset.
 */
export function advanceTripTrackerState(
  prevState,
  update = {},
  { routeGeometry = null, routeStops = [], nowMs = Date.now() } = {}
) {
  const nextDir = update.direction != null ? (Number(update.direction) === 1 ? 1 : 0) : (prevState?.direction ?? 0)
  const isDirectionChanged = prevState && prevState.direction !== nextDir

  const base = !prevState || isDirectionChanged
    ? createInitialTripTrackerState(prevState?.tripId || update.tripId, nextDir)
    : prevState

  const lat = Number(update.lat)
  const lng = Number(update.lng)
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return base
  }

  const parsedUpdatedAt = update.updatedAt ? new Date(update.updatedAt).getTime() : NaN
  const sampleMs = Number.isFinite(parsedUpdatedAt) ? parsedUpdatedAt : nowMs

  const { directedStops, directedCoords, cumKm, totalKm, stopDistancesKm } =
    buildDirectedRouteData(routeGeometry, routeStops, nextDir)

  if (directedCoords.length < 2 || directedStops.length === 0) {
    return base
  }

  // Duplicate unchanged coordinate & timestamp check -> avoid advancing consecutive counters twice on poll
  if (
    base.lastSampleAtMs === sampleMs &&
    base.lastRawLat === lat &&
    base.lastRawLng === lng
  ) {
    return base
  }

  const minKm = base.lastOnRouteKm != null ? Math.max(0, base.lastOnRouteKm - WINDOW_BEHIND_KM) : null
  const maxKm = base.lastOnRouteKm != null ? Math.min(totalKm, base.lastOnRouteKm + WINDOW_AHEAD_KM) : null
  const proj = projectPointWindowed({ lat, lng }, directedCoords, cumKm, minKm, maxKm)

  const distFromRouteMeters = Number.isFinite(proj.distKm) ? Math.round(proj.distKm * 1000) : 0
  const candidateKm = Number.isFinite(proj.kmAlongRoute) ? proj.kmAlongRoute : 0

  // Maintain recent raw positions (> 15m apart) for reliable direction of travel vector
  const prevRecent = Array.isArray(base.recentRawPositions) ? base.recentRawPositions : []
  const lastRecent = prevRecent[prevRecent.length - 1]
  const movedSinceRecentKm = lastRecent ? haversine(lastRecent.lat, lastRecent.lng, lat, lng) : Infinity
  const recentRawPositions = movedSinceRecentKm >= 0.015
    ? [...prevRecent.slice(-3), { lat, lng, ts: sampleMs }]
    : prevRecent

  // --- Hysteresis Off-Route Detection ---
  let routeState = base.routeState
  let wasRejoined = base.wasRejoined
  let farCount = base.farCount
  let farSinceMs = base.farSinceMs
  let nearCount = base.nearCount
  let offRouteSinceMs = base.offRouteSinceMs
  let maxOffRouteMeters = base.maxOffRouteMeters || 0

  if (distFromRouteMeters > OFF_ROUTE_ENTER_M) {
    nearCount = 0
    farCount = base.farCount + 1
    farSinceMs = base.farSinceMs ?? sampleMs
    maxOffRouteMeters = Math.max(maxOffRouteMeters, distFromRouteMeters)

    if (farCount >= OFF_ROUTE_CONSECUTIVE || sampleMs - farSinceMs >= OFF_ROUTE_DURATION_MS) {
      routeState = 'OFF_ROUTE'
      offRouteSinceMs = base.offRouteSinceMs ?? farSinceMs
      wasRejoined = false
    }
  } else if (distFromRouteMeters <= OFF_ROUTE_EXIT_M) {
    farCount = 0
    farSinceMs = null

    if (base.routeState === 'OFF_ROUTE') {
      nearCount = base.nearCount + 1
      if (nearCount >= OFF_ROUTE_CONSECUTIVE) {
        routeState = 'ON_ROUTE'
        wasRejoined = true
        nearCount = 0
        offRouteSinceMs = null
        maxOffRouteMeters = 0
      }
    } else {
      routeState = 'ON_ROUTE'
      nearCount = 0
    }
  } else {
    // Deadband (51m - 100m): preserve existing state to prevent flicker
    if (routeState === 'OFF_ROUTE') {
      maxOffRouteMeters = Math.max(maxOffRouteMeters, distFromRouteMeters)
    }
  }

  // --- Progress Update (Monotonic + Impossible Jump Rejection) ---
  // Never advance route progress or mark stops passed from points > 100m off the route line.
  let acceptedKm = base.lastOnRouteKm
  let lastProjectedPoint = base.lastProjectedPoint
  let lastAcceptedAtMs = base.lastAcceptedAtMs
  let isPositionSuspect = false
  let pendingSuspectKm = base.pendingSuspectKm
  let pendingSuspectAtMs = base.pendingSuspectAtMs
  const canUpdateProgress = routeState !== 'OFF_ROUTE' && distFromRouteMeters <= OFF_ROUTE_ENTER_M

  if (canUpdateProgress) {
    if (base.lastOnRouteKm == null) {
      acceptedKm = candidateKm
      lastProjectedPoint = proj.point
      lastAcceptedAtMs = sampleMs
      pendingSuspectKm = null
      pendingSuspectAtMs = null
    } else {
      const deltaKm = candidateKm - base.lastOnRouteKm
      const dtMs = Math.max(1000, sampleMs - (base.lastAcceptedAtMs ?? sampleMs))
      const dtHours = dtMs / 3600000
      const maxAllowedForwardKm = Math.max(0.15, MAX_PLAUSIBLE_SPEED_KMH * dtHours)

      if (deltaKm < -BACKWARD_TOLERANCE_KM) {
        // Larger backwards motion ignored (monotonic in current direction)
        acceptedKm = base.lastOnRouteKm
        pendingSuspectKm = null
        pendingSuspectAtMs = null
      } else if (deltaKm <= 0) {
        // Tiny backward GPS noise <= 30m: hold monotonic progress steady
        acceptedKm = base.lastOnRouteKm
        pendingSuspectKm = null
        pendingSuspectAtMs = null
      } else if (deltaKm > maxAllowedForwardKm) {
        // Exceeds 80 km/h: hold old progress and wait for 2 consecutive agreeing updates
        if (base.pendingSuspectKm != null) {
          const suspectDtHours = Math.max(1000, sampleMs - (base.pendingSuspectAtMs ?? sampleMs)) / 3600000
          const agreeTolerance = Math.max(0.25, MAX_PLAUSIBLE_SPEED_KMH * suspectDtHours)
          if (Math.abs(candidateKm - base.pendingSuspectKm) <= agreeTolerance) {
            acceptedKm = candidateKm
            lastProjectedPoint = proj.point
            lastAcceptedAtMs = sampleMs
            pendingSuspectKm = null
            pendingSuspectAtMs = null
            isPositionSuspect = false
          } else {
            isPositionSuspect = true
            acceptedKm = base.lastOnRouteKm
            pendingSuspectKm = candidateKm
            pendingSuspectAtMs = sampleMs
          }
        } else {
          isPositionSuspect = true
          acceptedKm = base.lastOnRouteKm
          pendingSuspectKm = candidateKm
          pendingSuspectAtMs = sampleMs
        }
      } else {
        // Normal forward movement along route
        acceptedKm = candidateKm
        lastProjectedPoint = proj.point
        lastAcceptedAtMs = sampleMs
        pendingSuspectKm = null
        pendingSuspectAtMs = null
      }
    }
  }

  // --- Sticky Stop Statuses (PASSED -> NEXT -> UPCOMING) ---
  const passedSet = new Set(base.passedStopIds || [])
  const minDistMap = { ...(base.minDistToStopKm || {}) }
  const effectiveKm = acceptedKm ?? 0

  if (canUpdateProgress && !isPositionSuspect) {
    for (let i = 0; i < directedStops.length; i++) {
      const rs = directedStops[i]
      const stop = rs.stop || rs
      const stopId = stop.id || rs.stop_id || rs.id
      if (!stopId) continue

      const dToStopKm = haversine(lat, lng, Number(stop.lat), Number(stop.lng))
      const prevMin = minDistMap[stopId] ?? Infinity
      minDistMap[stopId] = Math.min(prevMin, dToStopKm)

      if (passedSet.has(stopId)) continue

      const isTerminus = i === directedStops.length - 1
      const allPriorPassed =
        i === 0 ||
        directedStops.slice(0, i).every((p) => {
          const pId = p.stop?.id || p.stop_id || p.id
          return passedSet.has(pId)
        })

      if (isTerminus) {
        if (allPriorPassed && (effectiveKm >= totalKm - 0.04 || dToStopKm <= TERMINUS_ARRIVAL_KM)) {
          passedSet.add(stopId)
        }
      } else {
        const stopKm = stopDistancesKm[i] ?? 0
        const passedByKm = effectiveKm >= stopKm + STOP_PASSED_BEYOND_KM && allPriorPassed
        const passedByVisitAndMoveOn =
          allPriorPassed &&
          minDistMap[stopId] <= STOP_VISIT_RADIUS_KM &&
          dToStopKm >= STOP_DEPART_RADIUS_KM

        if (passedByKm || passedByVisitAndMoveOn) {
          passedSet.add(stopId)
        }
      }
    }
  } else if (routeState === 'OFF_ROUTE' && !isPositionSuspect) {
    // While OFF_ROUTE: coming within 60m of a stop marks it PASSED immediately,
    // and stops clearly behind travel direction (skipped or driven past) advance to following stops.
    for (let i = 0; i < directedStops.length; i++) {
      const rs = directedStops[i]
      const stop = rs.stop || rs
      const stopId = stop.id || rs.stop_id || rs.id
      if (!stopId) continue

      const dToStopKm = haversine(lat, lng, Number(stop.lat), Number(stop.lng))
      const prevMin = minDistMap[stopId] ?? Infinity
      minDistMap[stopId] = Math.min(prevMin, dToStopKm)

      if (passedSet.has(stopId)) continue

      const isTerminus = i === directedStops.length - 1
      const allPriorPassed =
        i === 0 ||
        directedStops.slice(0, i).every((p) => {
          const pId = p.stop?.id || p.stop_id || p.id
          return passedSet.has(pId)
        })

      if (!allPriorPassed) continue

      if (dToStopKm <= OFF_ROUTE_STOP_PASS_KM) {
        passedSet.add(stopId)
        continue
      }

      if (!isTerminus) {
        const stopBehind = isStopBehindTravelDirection(
          { lat, lng },
          recentRawPositions,
          { lat: Number(stop.lat), lng: Number(stop.lng) }
        )
        const approachedAndLeftBehind = minDistMap[stopId] <= 0.15 && dToStopKm > minDistMap[stopId] + 0.04
        const projectedFarAheadAndBehind = candidateKm > (stopDistancesKm[i] ?? 0) + 0.12 && stopBehind
        if ((stopBehind && approachedAndLeftBehind) || projectedFarAheadAndBehind) {
          passedSet.add(stopId)
        }
      }
    }
  }

  // Terminus cannot become NEXT if any prior stop is still un-passed
  const allNonTerminusPassed =
    directedStops.length <= 1 ||
    directedStops.slice(0, -1).every((rs) => passedSet.has(rs.stop?.id || rs.stop_id || rs.id))

  let nextStopIndex = directedStops.findIndex((rs) => {
    const id = rs.stop?.id || rs.stop_id || rs.id
    return !passedSet.has(id)
  })

  if (nextStopIndex === directedStops.length - 1 && !allNonTerminusPassed) {
    // Safety fallback: pick first non-terminus unpassed stop
    const firstNonTerm = directedStops.slice(0, -1).findIndex((rs) => {
      const id = rs.stop?.id || rs.stop_id || rs.id
      return !passedSet.has(id)
    })
    if (firstNonTerm !== -1) nextStopIndex = firstNonTerm
  }

  const terminusRs = directedStops[directedStops.length - 1]
  const terminusStopId = terminusRs?.stop?.id || terminusRs?.stop_id || terminusRs?.id
  const distToTerminusKm = terminusRs?.stop
    ? haversine(lat, lng, Number(terminusRs.stop.lat), Number(terminusRs.stop.lng))
    : Infinity

  const reachedTerminus =
    base.reachedTerminus ||
    (allNonTerminusPassed &&
      (passedSet.has(terminusStopId) ||
        effectiveKm >= totalKm - 0.04 ||
        (routeState !== 'OFF_ROUTE' && !isPositionSuspect && distToTerminusKm <= TERMINUS_ARRIVAL_KM)))

  if (reachedTerminus && terminusStopId) {
    passedSet.add(terminusStopId)
    nextStopIndex = directedStops.length - 1
  } else if (nextStopIndex === -1) {
    nextStopIndex = directedStops.length - 1
  }

  const stopStatuses = directedStops.map((rs, idx) => {
    const id = rs.stop?.id || rs.stop_id || rs.id
    let status = 'UPCOMING'
    if (passedSet.has(id)) {
      status = 'PASSED'
    } else if (idx === nextStopIndex) {
      status = 'NEXT'
    }
    return {
      stopId: id,
      stop: rs.stop || rs,
      seq: rs.seq ?? idx,
      kmAlongRoute: stopDistancesKm[idx] ?? 0,
      status,
    }
  })

  const progressPercent = reachedTerminus
    ? 100
    : totalKm > 0
      ? Math.min(100, Math.max(0, Math.round((effectiveKm / totalKm) * 100)))
      : 0

  return {
    tripId: base.tripId,
    direction: nextDir,
    lastOnRouteKm: acceptedKm,
    lastProjectedPoint,
    lastAcceptedAtMs,
    lastSampleAtMs: sampleMs,
    lastRawLat: lat,
    lastRawLng: lng,
    isPositionSuspect,
    pendingSuspectKm,
    pendingSuspectAtMs,
    routeState,
    wasRejoined,
    farCount,
    farSinceMs,
    nearCount,
    offRouteSinceMs,
    maxOffRouteMeters,
    distFromRouteMeters,
    recentRawPositions,
    reachedTerminus,
    passedStopIds: Array.from(passedSet),
    minDistToStopKm: minDistMap,
    stopStatuses,
    nextStopIndex,
    nextStop: directedStops[nextStopIndex] || null,
    progressPercent,
    totalKm,
  }
}
