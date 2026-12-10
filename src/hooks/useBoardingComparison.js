import { useState, useEffect, useMemo } from 'react'
import { useLiveStore } from '@/store/liveStore'
import { useDataStore } from '@/store/dataStore'
import { resolveBoardingStop, calculateBusEta } from '@/lib/eta'
import { snapBusToPath } from '@/lib/geo'
import {
  getRoutePathSync,
  fetchWalkingRoute,
  buildApproximateWalkResult,
} from '@/lib/roadRouting'
import {
  updateOffRouteDetour,
  getCachedDetour,
  computeSmoothedDetourEta,
} from '@/lib/detourRouter'

export function formatDistanceLabel(distanceMeters) {
  const m = Number(distanceMeters)
  if (!Number.isFinite(m) || m < 0) return '--'
  if (m < 1000) return `${Math.round(m)} m`
  return `${(m / 1000).toFixed(1)} km`
}

/**
 * Resolves ONE consistent boarding stop ("Your stop"), OSRM/fallback walking distance+time,
 * next stop of the bus, smoothed detour-based ETAs when off route, stop statuses,
 * and ahead/next-bus suggestions for UserBusComparison and LivePage.
 */
export function useBoardingComparison({
  userPos,
  selectedTrip,
  stops = [],
  routeStops = [],
  routes: routesProp = null,
  schedules = [],
  trips: tripsProp = null,
  boardingStopId = null,
}) {
  const { positionsByTrip, speedsByTrip, trackerByTrip, detourByTrip, trips: storeTrips } = useLiveStore()
  const { routes: storeRoutes } = useDataStore()

  const routes = routesProp || storeRoutes || []
  const trips = tripsProp || storeTrips || []

  const core = useMemo(() => {
    if (!selectedTrip?.position) return null

    const bLat = Number(selectedTrip.position.lat)
    const bLng = Number(selectedTrip.position.lng)
    if (!Number.isFinite(bLat) || !Number.isFinite(bLng)) return null

    const tripRouteStops = routeStops
      .filter((rs) => rs.route_id === selectedTrip.route_id)
      .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
      .map((rs) => ({
        ...rs,
        stop: stops.find((s) => s.id === rs.stop_id) || { id: rs.stop_id },
      }))

    if (tripRouteStops.length === 0) return null

    const routeObj = routes.find((r) => r.id === selectedTrip.route_id) || selectedTrip.route || null
    const pathInfo = getRoutePathSync(routeObj, tripRouteStops)
    const activeGeom = pathInfo.polyline

    const trackerState =
      selectedTrip.trackerState ||
      trackerByTrip?.[selectedTrip.id] ||
      null
    const isOffRoute = Boolean(
      selectedTrip.is_off_route || trackerState?.routeState === 'OFF_ROUTE'
    )

    const busSnap = !isOffRoute
      ? snapBusToPath({ lat: bLat, lng: bLng }, activeGeom, 60, selectedTrip.direction || 0)
      : null

    const effectiveBusPos = busSnap?.isSnapped
      ? {
          lat: busSnap.projectedLat,
          lng: busSnap.projectedLng,
          speed_kmh: selectedTrip.position.speed_kmh,
        }
      : { lat: bLat, lng: bLng, speed_kmh: selectedTrip.position.speed_kmh }

    const resolved = resolveBoardingStop({
      boardingStopId,
      tripRouteStops,
      direction: selectedTrip.direction || 0,
      busPosition: effectiveBusPos,
      userPosition: userPos,
      routeGeometry: activeGeom,
      positionHistory: positionsByTrip[selectedTrip.id] || [],
      speedHistory: speedsByTrip[selectedTrip.id] || [],
      status: selectedTrip.status,
      trackerState,
    })

    if (!resolved.boardingStop) return null

    // Find next active bus ETA on same route & direction (when passed, terminus reached, or no stop within 2km)
    let nextLiveBusEtaMin = null
    if ((resolved.boardingStopEta?.hasPassed || resolved.noStopAheadNearUser || resolved.nextStopEta?.reachedTerminus) && resolved.boardingStop?.id) {
      for (const other of trips) {
        if (
          other.id !== selectedTrip.id &&
          other.route_id === selectedTrip.route_id &&
          (other.direction || 0) === (selectedTrip.direction || 0) &&
          other.status !== 'ended' &&
          other.status !== 'breakdown'
        ) {
          const otherTracker = other.trackerState || trackerByTrip?.[other.id] || null
          if (!other.position?.lat || !other.position?.lng) continue
          const otherEta = calculateBusEta({
            busPosition: other.position,
            routeStops: tripRouteStops,
            direction: other.direction || 0,
            targetStopId: resolved.boardingStop.id,
            positionHistory: positionsByTrip[other.id] || [],
            speedHistory: speedsByTrip[other.id] || [],
            routeGeometry: activeGeom,
            status: other.status,
            trackerState: otherTracker,
          })
          if (!otherEta.hasPassed && !otherEta.reachedTerminus && Number.isFinite(otherEta.etaMinutes)) {
            if (nextLiveBusEtaMin === null || otherEta.etaMinutes < nextLiveBusEtaMin) {
              nextLiveBusEtaMin = otherEta.etaMinutes
            }
          }
        }
      }
    }

    const sched = schedules.find((s) => s.route_id === selectedTrip.route_id)
    const nextBusMinutes = nextLiveBusEtaMin ?? sched?.headway_min ?? 15

    const updatedMs = selectedTrip.position.updated_at
      ? new Date(selectedTrip.position.updated_at).getTime()
      : Date.now()
    const updatedSecondsAgo = Number.isFinite(updatedMs)
      ? Math.max(0, Math.floor((Date.now() - updatedMs) / 1000))
      : 0

    return {
      boardingStop: resolved.boardingStop,
      isFromJourney: resolved.isFromJourney,
      nextStopEta: resolved.nextStopEta,
      boardingStopEta: resolved.boardingStopEta,
      aheadCatchableStop: resolved.aheadCatchableStop,
      nearestRouteStop: resolved.nearestRouteStop,
      noStopAheadNearUser: Boolean(resolved.noStopAheadNearUser),
      stopStatuses: trackerState?.stopStatuses || [],
      reachedTerminus: Boolean(trackerState?.reachedTerminus || resolved.nextStopEta?.reachedTerminus),
      isOffRoute,
      trackerState,
      activeGeom,
      nextBusMinutes,
      hasLiveNextBus: nextLiveBusEtaMin !== null,
      updatedSecondsAgo,
      bLat,
      bLng,
    }
  }, [
    selectedTrip,
    stops,
    routeStops,
    routes,
    schedules,
    trips,
    boardingStopId,
    userPos,
    trackerByTrip,
    positionsByTrip,
    speedsByTrip,
  ])

  const uLat = Number(userPos?.lat)
  const uLng = Number(userPos?.lng)
  const hasValidUserPos = Number.isFinite(uLat) && Number.isFinite(uLng)
  const targetStop = core?.boardingStop
  const bStopLat = Number(targetStop?.lat)
  const bStopLng = Number(targetStop?.lng)
  const hasValidStopPos = Number.isFinite(bStopLat) && Number.isFinite(bStopLng)

  const syncWalk = useMemo(() => {
    if (!hasValidUserPos || !hasValidStopPos) return null
    return buildApproximateWalkResult({ lat: uLat, lng: uLng }, { lat: bStopLat, lng: bStopLng })
  }, [hasValidUserPos, hasValidStopPos, uLat, uLng, bStopLat, bStopLng])

  const walkKey =
    hasValidUserPos && hasValidStopPos && targetStop?.id
      ? `${targetStop.id}:${uLat.toFixed(4)},${uLng.toFixed(4)}`
      : null

  const [osrmWalkState, setOsrmWalkState] = useState({ key: null, data: null })

  useEffect(() => {
    if (!walkKey || !hasValidUserPos || !hasValidStopPos) return
    let cancelled = false
    const ac = new AbortController()

    fetchWalkingRoute(
      { lat: uLat, lng: uLng },
      { lat: bStopLat, lng: bStopLng },
      { signal: ac.signal, stopId: targetStop?.id }
    ).then((res) => {
      if (!cancelled && res) {
        setOsrmWalkState({ key: walkKey, data: res })
      }
    })

    return () => {
      cancelled = true
      ac.abort()
    }
  }, [walkKey, hasValidUserPos, hasValidStopPos, uLat, uLng, bStopLat, bStopLng, targetStop?.id])

  // Trigger/update off-route OSRM detour for selected off-route bus
  const nextBusStopObj = core?.nextStopEta?.nextStop?.stop || core?.nextStopEta?.nextStop || null
  const storeDetour = selectedTrip?.id ? detourByTrip?.[selectedTrip.id] || null : null
  const [localDetour, setLocalDetour] = useState(null)

  const offRouteKey =
    core?.isOffRoute && !core?.reachedTerminus && selectedTrip?.id && nextBusStopObj?.id
      ? `${selectedTrip.id}:${nextBusStopObj.id}:${core.bLat.toFixed(4)},${core.bLng.toFixed(4)}`
      : null

  useEffect(() => {
    if (!offRouteKey || !core?.isOffRoute || core?.reachedTerminus) return
    let cancelled = false

    updateOffRouteDetour({
      tripId: selectedTrip.id,
      busPos: { lat: core.bLat, lng: core.bLng },
      nextStop: nextBusStopObj,
      nextStopKm: core.nextStopEta?.nextStopKmAlong ?? 0,
      routeGeometry: core.activeGeom,
      lastOnRouteKm: core.trackerState?.lastOnRouteKm ?? 0,
      direction: selectedTrip.direction || 0,
    }).then((res) => {
      if (!cancelled && res) {
        setLocalDetour({ tripId: selectedTrip.id, detour: res })
      }
    })

    return () => {
      cancelled = true
    }
  }, [
    offRouteKey,
    core?.isOffRoute,
    core?.reachedTerminus,
    core?.bLat,
    core?.bLng,
    core?.nextStopEta?.nextStopKmAlong,
    core?.activeGeom,
    core?.trackerState?.lastOnRouteKm,
    selectedTrip?.id,
    selectedTrip?.direction,
    nextBusStopObj,
  ])

  const walkInfo =
    walkKey && osrmWalkState.key === walkKey && osrmWalkState.data ? osrmWalkState.data : syncWalk

  if (!core) return null

  const activeDetour = core.isOffRoute && !core.reachedTerminus
    ? (storeDetour ||
       (localDetour?.tripId === selectedTrip?.id ? localDetour.detour : null) ||
       getCachedDetour(selectedTrip?.id, { lat: core.bLat, lng: core.bLng }, nextBusStopObj))
    : null

  // Merge smoothed detour ETA into nextStopEta & boardingStopEta while off route
  let mergedNextStopEta = core.nextStopEta
  let mergedBoardingStopEta = core.boardingStopEta

  if (core.isOffRoute && !core.reachedTerminus && activeDetour) {
    const speedKmh = core.nextStopEta?.speedKmh || 20
    const hasSpeed = core.nextStopEta?.hasSpeed !== false

    const nextStopSmoothedMin = computeSmoothedDetourEta({
      tripId: selectedTrip?.id,
      stopId: nextBusStopObj?.id,
      distanceMeters: activeDetour.distanceMeters,
      extraSavedKm: 0,
      extraStops: 0,
      clampedSpeedKmh: speedKmh,
      osrmDurationSec: activeDetour.osrmDurationSec,
      hasSpeed,
    })

    mergedNextStopEta = {
      ...core.nextStopEta,
      etaMinutes: nextStopSmoothedMin,
      remainingKm: Math.round((activeDetour.distanceMeters / 1000) * 10) / 10,
      isApproxEta: true,
      isOffRoute: true,
    }

    if (!core.boardingStopEta?.hasPassed) {
      const extraKm = core.boardingStopEta?.savedAfterNextStopKm || 0
      const extraStops = core.boardingStopEta?.stopsAfterNextCount || 0
      const totalDetourPlusSavedM = activeDetour.distanceMeters + Math.round(extraKm * 1000)

      const boardingSmoothedMin = computeSmoothedDetourEta({
        tripId: selectedTrip?.id,
        stopId: targetStop?.id,
        distanceMeters: activeDetour.distanceMeters,
        extraSavedKm: extraKm,
        extraStops,
        clampedSpeedKmh: speedKmh,
        osrmDurationSec: activeDetour.osrmDurationSec,
        hasSpeed,
      })

      mergedBoardingStopEta = {
        ...core.boardingStopEta,
        etaMinutes: boardingSmoothedMin,
        remainingKm: Math.round((totalDetourPlusSavedM / 1000) * 10) / 10,
        isApproxEta: true,
        isOffRoute: true,
      }
    }
  }

  return {
    ...core,
    activeDetour,
    nextStopEta: mergedNextStopEta,
    boardingStopEta: mergedBoardingStopEta,
    walkInfo,
    distToStopStr: walkInfo ? formatDistanceLabel(walkInfo.distanceMeters) : '--',
  }
}
