import { useState, useEffect, useMemo } from 'react'
import { useLiveStore } from '@/store/liveStore'
import { useDataStore } from '@/store/dataStore'
import { resolveBoardingStop, calculateBusEta } from '@/lib/eta'
import { snapBusToPath } from '@/lib/geo'
import {
  getRoutePathSync,
  fetchWalkingRoute,
  buildApproximateWalkResult,
  fetchOffRouteEtaDriving,
} from '@/lib/roadRouting'

export function formatDistanceLabel(distanceMeters) {
  const m = Number(distanceMeters)
  if (!Number.isFinite(m) || m < 0) return '--'
  if (m < 1000) return `${Math.round(m)} m`
  return `${(m / 1000).toFixed(1)} km`
}

/**
 * Resolves ONE consistent boarding stop ("Your stop"), OSRM/fallback walking distance+time,
 * next stop of the bus, off-route driving ETA (when deviated), stop statuses, and ahead/next-bus
 * suggestions for both UserBusComparison and LivePage.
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
  const { positionsByTrip, speedsByTrip, trackerByTrip, trips: storeTrips } = useLiveStore()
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

    // Only snap ETA anchor onto polyline if ON_ROUTE; when OFF_ROUTE use real position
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

    // Find next active bus ETA on same route & direction (when selected bus passed or terminus reached)
    let nextLiveBusEtaMin = null
    if (resolved.boardingStopEta?.hasPassed && resolved.boardingStop?.id) {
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

    return {
      boardingStop: resolved.boardingStop,
      isFromJourney: resolved.isFromJourney,
      nextStopEta: resolved.nextStopEta,
      boardingStopEta: resolved.boardingStopEta,
      aheadCatchableStop: resolved.aheadCatchableStop,
      nearestRouteStop: resolved.nearestRouteStop,
      stopStatuses: trackerState?.stopStatuses || [],
      reachedTerminus: Boolean(trackerState?.reachedTerminus || resolved.nextStopEta?.reachedTerminus),
      isOffRoute,
      trackerState,
      nextBusMinutes,
      hasLiveNextBus: nextLiveBusEtaMin !== null,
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

  // Off-route OSRM driving ETA to next stop & boarding stop (max 1 req / 15s per bus)
  const nextBusStopObj = core?.nextStopEta?.nextStop?.stop || core?.nextStopEta?.nextStop || null
  const offRouteKey =
    core?.isOffRoute && selectedTrip?.id && nextBusStopObj?.id
      ? `${selectedTrip.id}:${nextBusStopObj.id}:${targetStop?.id || ''}:${core.bLat.toFixed(3)},${core.bLng.toFixed(3)}`
      : null

  const [offRouteEtaState, setOffRouteEtaState] = useState({ key: null, nextEta: null, boardingEta: null })

  useEffect(() => {
    if (!offRouteKey || !core?.isOffRoute || core?.reachedTerminus) return
    let cancelled = false
    const ac = new AbortController()
    const speedKmh = core?.nextStopEta?.speedKmh || 20
    const rawBus = { lat: core.bLat, lng: core.bLng }

    const runOffRouteFetch = async () => {
      const tasks = []
      if (nextBusStopObj?.lat != null && nextBusStopObj?.lng != null) {
        tasks.push(
          fetchOffRouteEtaDriving(rawBus, nextBusStopObj, {
            tripId: selectedTrip.id,
            stopId: nextBusStopObj.id,
            speedKmh,
            signal: ac.signal,
          })
        )
      } else {
        tasks.push(Promise.resolve(null))
      }

      if (
        targetStop?.id &&
        targetStop.id !== nextBusStopObj?.id &&
        hasValidStopPos &&
        !core?.boardingStopEta?.hasPassed
      ) {
        tasks.push(
          fetchOffRouteEtaDriving(rawBus, targetStop, {
            tripId: selectedTrip.id,
            stopId: targetStop.id,
            speedKmh,
            signal: ac.signal,
          })
        )
      } else {
        tasks.push(Promise.resolve(null))
      }

      const [nextRes, boardingRes] = await Promise.all(tasks)
      if (!cancelled) {
        setOffRouteEtaState({
          key: offRouteKey,
          nextEta: nextRes,
          boardingEta: targetStop?.id === nextBusStopObj?.id ? nextRes : boardingRes,
        })
      }
    }

    runOffRouteFetch()
    return () => {
      cancelled = true
      ac.abort()
    }
  }, [
    offRouteKey,
    core?.isOffRoute,
    core?.reachedTerminus,
    core?.bLat,
    core?.bLng,
    core?.nextStopEta?.speedKmh,
    core?.boardingStopEta?.hasPassed,
    selectedTrip?.id,
    nextBusStopObj,
    targetStop,
    hasValidStopPos,
  ])

  const walkInfo =
    walkKey && osrmWalkState.key === walkKey && osrmWalkState.data ? osrmWalkState.data : syncWalk

  if (!core) return null

  // Merge off-route OSRM ETA override if active
  let mergedNextStopEta = core.nextStopEta
  let mergedBoardingStopEta = core.boardingStopEta

  if (core.isOffRoute && !core.reachedTerminus) {
    if (offRouteEtaState.key === offRouteKey && offRouteEtaState.nextEta) {
      mergedNextStopEta = {
        ...core.nextStopEta,
        etaMinutes: offRouteEtaState.nextEta.etaMinutes,
        remainingKm: offRouteEtaState.nextEta.distanceKm,
        isApproxEta: true,
        isOffRoute: true,
      }
    }
    if (
      !core.boardingStopEta?.hasPassed &&
      offRouteEtaState.key === offRouteKey &&
      offRouteEtaState.boardingEta
    ) {
      mergedBoardingStopEta = {
        ...core.boardingStopEta,
        etaMinutes: offRouteEtaState.boardingEta.etaMinutes,
        remainingKm: offRouteEtaState.boardingEta.distanceKm,
        isApproxEta: true,
        isOffRoute: true,
      }
    }
  }

  return {
    ...core,
    nextStopEta: mergedNextStopEta,
    boardingStopEta: mergedBoardingStopEta,
    walkInfo,
    distToStopStr: walkInfo ? formatDistanceLabel(walkInfo.distanceMeters) : '--',
  }
}
