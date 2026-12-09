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

export function formatDistanceLabel(distanceMeters) {
  const m = Number(distanceMeters)
  if (!Number.isFinite(m) || m < 0) return '--'
  if (m < 1000) return `${Math.round(m)} m`
  return `${(m / 1000).toFixed(1)} km`
}

/**
 * Resolves ONE consistent boarding stop ("Your stop"), OSRM/fallback walking distance+time,
 * next stop of the bus, and bus ETA along the road path for both Banner and Detail Card.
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
  const { positionsByTrip, speedsByTrip, trips: storeTrips } = useLiveStore()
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

    const busSnap = snapBusToPath(
      { lat: bLat, lng: bLng },
      activeGeom,
      60,
      selectedTrip.direction || 0
    )

    const effectiveBusPos = busSnap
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
    })

    if (!resolved.boardingStop) return null

    // Find next active bus ETA on the same route & direction (if selected bus already passed)
    let nextLiveBusEtaMin = null
    if (resolved.boardingStopEta?.hasPassed && resolved.boardingStop?.id) {
      for (const other of trips) {
        if (
          other.id !== selectedTrip.id &&
          other.route_id === selectedTrip.route_id &&
          (other.direction || 0) === (selectedTrip.direction || 0) &&
          other.status !== 'ended' &&
          other.status !== 'breakdown' &&
          other.position?.lat != null &&
          other.position?.lng != null
        ) {
          const otherEta = calculateBusEta({
            busPosition: other.position,
            routeStops: tripRouteStops,
            direction: other.direction || 0,
            targetStopId: resolved.boardingStop.id,
            positionHistory: positionsByTrip[other.id] || [],
            speedHistory: speedsByTrip[other.id] || [],
            routeGeometry: activeGeom,
            status: other.status,
          })
          if (!otherEta.hasPassed && Number.isFinite(otherEta.etaMinutes)) {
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
      nextBusMinutes,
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

  const walkInfo =
    walkKey && osrmWalkState.key === walkKey && osrmWalkState.data ? osrmWalkState.data : syncWalk

  if (!core) return null

  return {
    ...core,
    walkInfo,
    distToStopStr: walkInfo ? formatDistanceLabel(walkInfo.distanceMeters) : '--',
  }
}
