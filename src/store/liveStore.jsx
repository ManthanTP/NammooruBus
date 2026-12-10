import { create } from 'zustand'
import { supabase } from '@/lib/supabase'
import { resolveCrowdLevel, normalizeCrowdLevel } from '@/lib/crowd'
import { advanceTripTrackerState } from '@/lib/tripTracker'
import { getRoutePathSync } from '@/lib/roadRouting'
import { updateOffRouteDetour, clearDetourForTrip } from '@/lib/detourRouter'
import { useDataStore } from '@/store/dataStore'

function resolveRouteContextForTrip(trip) {
  const { routes, routeStops, stops } = useDataStore.getState()
  const routeObj = routes.find((r) => r.id === trip.route_id) || trip.route || null
  const rStops = routeStops
    .filter((rs) => rs.route_id === trip.route_id)
    .map((rs) => ({
      ...rs,
      stop: stops.find((s) => s.id === rs.stop_id) || { id: rs.stop_id },
    }))
    .filter((rs) => rs.stop?.lat != null && rs.stop?.lng != null)
  const pathSync = rStops.length > 0 ? getRoutePathSync(routeObj, rStops) : { polyline: [] }
  return { routeObj, rStops, polyline: pathSync.polyline }
}

function updateTripTracker(prevTrackerMap, trip, pos, now = Date.now()) {
  if (!trip?.id || pos?.lat == null || pos?.lng == null) {
    return prevTrackerMap[trip?.id] || null
  }
  const { rStops, polyline } = resolveRouteContextForTrip(trip)
  if (rStops.length === 0) {
    return prevTrackerMap[trip.id] || null
  }

  return advanceTripTrackerState(
    prevTrackerMap[trip.id] || null,
    {
      tripId: trip.id,
      lat: pos.lat,
      lng: pos.lng,
      updatedAt: pos.updated_at,
      direction: trip.direction || 0,
    },
    {
      routeGeometry: polyline,
      routeStops: rStops,
      nowMs: now,
    }
  )
}

function computeEffectiveTripCrowd(trip, reportsByTrip, now = Date.now()) {
  const reports = reportsByTrip[trip.id] || []
  const resolved = resolveCrowdLevel({
    driverCrowdLevel: trip.driver_crowd_level ?? (trip.driver_crowd_updated_at ? trip.crowd_level : null),
    driverCrowdUpdatedAt: trip.driver_crowd_updated_at,
    passengerReports: reports,
    now,
  })
  // If database does not yet have driver_crowd_updated_at column migrated, fall back to trip.crowd_level if recent
  if (resolved.level === 'unknown' && trip.crowd_level && !trip.driver_crowd_updated_at && reports.length === 0) {
    const norm = normalizeCrowdLevel(trip.crowd_level)
    if (norm) return { ...resolved, level: norm }
  }
  return resolved
}

export const useLiveStore = create((set, get) => ({
  trips: [], // Active trips with joined bus_positions, route, trackerState, and effective crowd
  trackerByTrip: {}, // Map of trip_id -> stateful windowed tracker state
  detourByTrip: {}, // Map of trip_id -> off-route OSRM / fallback detour state
  speedsByTrip: {}, // Map of trip_id -> array of recent real speeds (> 1 km/h)
  positionsByTrip: {}, // Map of trip_id -> array of last 5 position updates { lat, lng, speed_kmh, updated_at }
  crowdReportsByTrip: {}, // Map of trip_id -> recent passenger crowd_reports
  selectedTripId: null,
  isReconnecting: false,
  subscriberCount: 0,
  channel: null,
  pollTimer: null,
  staleTimer: null,

  setSelectedTripId: (id) => set({ selectedTripId: id }),

  getActiveCount: () => {
    const now = Date.now()
    return get().trips.filter((t) => {
      if (t.status === 'ended') return false
      if (!t.position?.updated_at) return false
      const ageMs = now - new Date(t.position.updated_at).getTime()
      return ageMs < 300 * 1000
    }).length
  },

  fetchActiveTrips: async () => {
    try {
      let tripsData = null
      let tripsError = null

      const fullSelect = `
        id,
        direction,
        status,
        crowd_level,
        driver_crowd_level,
        driver_crowd_updated_at,
        delay_reason,
        delay_minutes,
        breakdown_note,
        diversion_note,
        is_off_route,
        off_route_since,
        started_at,
        route_id,
        bus_id,
        driver_id,
        bus:buses(id, reg_no),
        route:routes(id, code, name_en, name_kn, color, geometry, two_way),
        position:bus_positions(lat, lng, speed_kmh, heading, updated_at)
      `

      const res = await supabase
        .from('trips')
        .select(fullSelect)
        .neq('status', 'ended')

      if (res.error && (res.error.message?.includes('column') || res.error.code === '42703')) {
        // Fallback if 001 migration has not been executed yet on live DB
        const fallback = await supabase
          .from('trips')
          .select(`
            id,
            direction,
            status,
            crowd_level,
            started_at,
            route_id,
            bus_id,
            driver_id,
            bus:buses(id, reg_no),
            route:routes(id, code, name_en, name_kn, color, geometry),
            position:bus_positions(lat, lng, speed_kmh, heading, updated_at)
          `)
          .neq('status', 'ended')
        tripsData = fallback.data
        tripsError = fallback.error
      } else {
        tripsData = res.data
        tripsError = res.error
      }

      if (tripsError) throw tripsError

      const now = Date.now()
      const validTrips = (tripsData || []).filter((t) => {
        if (!t.position?.updated_at) return false
        const ageMs = now - new Date(t.position.updated_at).getTime()
        return ageMs <= 300 * 1000
      })

      // Fetch recent crowd_reports (last 10 min) for active trips
      const activeIds = validTrips.map((t) => t.id)
      const reportsByTrip = { ...get().crowdReportsByTrip }
      if (activeIds.length > 0) {
        try {
          const tenMinAgo = new Date(now - 10 * 60 * 1000).toISOString()
          const { data: crData } = await supabase
            .from('crowd_reports')
            .select('trip_id, level, created_at')
            .in('trip_id', activeIds)
            .gte('created_at', tenMinAgo)
            .order('created_at', { ascending: false })

          if (Array.isArray(crData)) {
            activeIds.forEach((id) => {
              reportsByTrip[id] = []
            })
            crData.forEach((r) => {
              if (!reportsByTrip[r.trip_id]) reportsByTrip[r.trip_id] = []
              reportsByTrip[r.trip_id].push(r)
            })
          }
        } catch (_) {
          // crowd_reports may not have public read RLS before migration 001
        }
      }

      const speeds = { ...get().speedsByTrip }
      const positions = { ...get().positionsByTrip }
      const trackers = { ...get().trackerByTrip }

      const enrichedTrips = validTrips.map((t) => {
        const pos = t.position
        if (pos?.speed_kmh !== undefined && pos?.speed_kmh !== null && Number(pos.speed_kmh) > 1) {
          if (!speeds[t.id]) speeds[t.id] = []
          speeds[t.id] = [...speeds[t.id].slice(-9), Number(pos.speed_kmh)]
        }

        if (pos?.lat != null && pos?.lng != null) {
          const prevList = positions[t.id] || []
          const last = prevList[prevList.length - 1]
          if (!last || last.updated_at !== pos.updated_at || last.lat !== pos.lat || last.lng !== pos.lng) {
            positions[t.id] = [
              ...prevList.slice(-4),
              {
                lat: Number(pos.lat),
                lng: Number(pos.lng),
                speed_kmh: pos.speed_kmh,
                updated_at: pos.updated_at,
              },
            ]
          }
          const nextTracker = updateTripTracker(trackers, t, pos, now)
          if (nextTracker) trackers[t.id] = nextTracker
        }

        const crowdInfo = computeEffectiveTripCrowd(t, reportsByTrip, now)
        const trackerState = trackers[t.id] || null
        const isOffRoute = trackerState
          ? trackerState.routeState === 'OFF_ROUTE'
          : Boolean(t.is_off_route)

        if (!isOffRoute && get().detourByTrip[t.id]) {
          clearDetourForTrip(t.id)
        } else if (isOffRoute && trackerState?.nextStop) {
          const { polyline } = resolveRouteContextForTrip(t)
          const nextStStatus = trackerState.stopStatuses?.[trackerState.nextStopIndex]
          updateOffRouteDetour({
            tripId: t.id,
            busPos: pos,
            nextStop: trackerState.nextStop,
            nextStopKm: nextStStatus?.kmAlongRoute ?? 0,
            routeGeometry: polyline,
            lastOnRouteKm: trackerState.lastOnRouteKm ?? 0,
            direction: t.direction || 0,
          }).then((detour) => {
            if (detour) {
              set((s) => ({
                detourByTrip: { ...s.detourByTrip, [t.id]: detour },
              }))
            }
          })
        }

        return {
          ...t,
          trackerState,
          is_off_route: isOffRoute,
          effective_crowd: crowdInfo.level,
          crowd_source: crowdInfo.source,
          crowd_report_count: crowdInfo.recentReportCount,
        }
      })

      set({
        trips: enrichedTrips,
        trackerByTrip: trackers,
        speedsByTrip: speeds,
        positionsByTrip: positions,
        crowdReportsByTrip: reportsByTrip,
        isReconnecting: false,
      })
    } catch (err) {
      console.warn('Live tracking fetch failed, marking reconnecting:', err)
      set({ isReconnecting: true })
    }
  },

  subscribe: () => {
    const count = get().subscriberCount + 1
    set({ subscriberCount: count })

    if (get().channel) return

    get().fetchActiveTrips()

    const pollTimer = setInterval(() => {
      get().fetchActiveTrips()
    }, 10000)

    const staleTimer = setInterval(() => {
      const now = Date.now()
      const reportsByTrip = get().crowdReportsByTrip
      set((state) => ({
        trips: state.trips
          .filter((t) => {
            if (t.status === 'ended') return false
            if (!t.position?.updated_at) return false
            const ageMs = now - new Date(t.position.updated_at).getTime()
            return ageMs < 300 * 1000
          })
          .map((t) => {
            const crowdInfo = computeEffectiveTripCrowd(t, reportsByTrip, now)
            return {
              ...t,
              effective_crowd: crowdInfo.level,
              crowd_source: crowdInfo.source,
              crowd_report_count: crowdInfo.recentReportCount,
            }
          }),
      }))
    }, 5000)

    const channel = supabase
      .channel('nammooru-live-changes')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'bus_positions' },
        (payload) => {
          const { eventType, new: newPos, old: oldPos } = payload
          if (eventType === 'DELETE') {
            set((state) => ({
              trips: state.trips.filter((t) => t.id !== oldPos.trip_id),
            }))
            return
          }

          if (newPos) {
            set((state) => {
              const tripIndex = state.trips.findIndex((t) => t.id === newPos.trip_id)
              if (tripIndex === -1) {
                get().fetchActiveTrips()
                return state
              }

              const updatedTrips = [...state.trips]
              const nowMs = Date.now()
              const nextTracker = updateTripTracker(state.trackerByTrip, updatedTrips[tripIndex], newPos, nowMs)
              const updatedTrackers = nextTracker
                ? { ...state.trackerByTrip, [newPos.trip_id]: nextTracker }
                : state.trackerByTrip

              const isOffRoute = nextTracker
                ? nextTracker.routeState === 'OFF_ROUTE'
                : Boolean(updatedTrips[tripIndex].is_off_route)

              const updatedDetours = { ...state.detourByTrip }
              if (!isOffRoute) {
                clearDetourForTrip(newPos.trip_id)
                delete updatedDetours[newPos.trip_id]
              } else if (nextTracker?.nextStop) {
                const { polyline } = resolveRouteContextForTrip(updatedTrips[tripIndex])
                const nextStStatus = nextTracker.stopStatuses?.[nextTracker.nextStopIndex]
                updateOffRouteDetour({
                  tripId: newPos.trip_id,
                  busPos: newPos,
                  nextStop: nextTracker.nextStop,
                  nextStopKm: nextStStatus?.kmAlongRoute ?? 0,
                  routeGeometry: polyline,
                  lastOnRouteKm: nextTracker.lastOnRouteKm ?? 0,
                  direction: updatedTrips[tripIndex].direction || 0,
                }).then((detour) => {
                  if (detour) {
                    set((s) => ({
                      detourByTrip: { ...s.detourByTrip, [newPos.trip_id]: detour },
                    }))
                  }
                })
              }

              updatedTrips[tripIndex] = {
                ...updatedTrips[tripIndex],
                position: newPos,
                trackerState: nextTracker || updatedTrips[tripIndex].trackerState,
                is_off_route: isOffRoute,
              }

              const currentSpeeds = state.speedsByTrip[newPos.trip_id] || []
              const repSpeed = Number(newPos.speed_kmh)
              const updatedSpeeds = Number.isFinite(repSpeed) && repSpeed > 1
                ? {
                    ...state.speedsByTrip,
                    [newPos.trip_id]: [...currentSpeeds.slice(-9), repSpeed],
                  }
                : state.speedsByTrip

              const prevPosList = state.positionsByTrip[newPos.trip_id] || []
              const updatedPositions = {
                ...state.positionsByTrip,
                [newPos.trip_id]: [
                  ...prevPosList.slice(-4),
                  {
                    lat: Number(newPos.lat),
                    lng: Number(newPos.lng),
                    speed_kmh: newPos.speed_kmh,
                    updated_at: newPos.updated_at || new Date().toISOString(),
                  },
                ],
              }

              return {
                trips: updatedTrips,
                trackerByTrip: updatedTrackers,
                detourByTrip: updatedDetours,
                speedsByTrip: updatedSpeeds,
                positionsByTrip: updatedPositions,
                isReconnecting: false,
              }
            })
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'trips' },
        (payload) => {
          const { eventType, new: newTrip } = payload
          if (eventType === 'UPDATE' && newTrip.status === 'ended') {
            set((state) => ({
              trips: state.trips.filter((t) => t.id !== newTrip.id),
            }))
            return
          }

          if (newTrip) {
            set((state) => {
              const tripIndex = state.trips.findIndex((t) => t.id === newTrip.id)
              if (tripIndex === -1) {
                get().fetchActiveTrips()
                return state
              }

              const updatedTrips = [...state.trips]
              const existingTrip = updatedTrips[tripIndex]
              const directionChanged =
                newTrip.direction != null && newTrip.direction !== existingTrip.direction

              const merged = {
                ...existingTrip,
                direction: newTrip.direction ?? existingTrip.direction,
                status: newTrip.status,
                crowd_level: newTrip.crowd_level,
                driver_crowd_level: newTrip.driver_crowd_level ?? existingTrip.driver_crowd_level,
                driver_crowd_updated_at: newTrip.driver_crowd_updated_at ?? existingTrip.driver_crowd_updated_at,
                delay_reason: newTrip.delay_reason,
                delay_minutes: newTrip.delay_minutes,
                breakdown_note: newTrip.breakdown_note,
                diversion_note: newTrip.diversion_note,
                is_off_route: newTrip.is_off_route ?? existingTrip.is_off_route,
                off_route_since: newTrip.off_route_since ?? existingTrip.off_route_since,
              }
              const nextTrackers = { ...state.trackerByTrip }
              if (directionChanged && merged.position) {
                const resetTracker = updateTripTracker(nextTrackers, merged, merged.position, Date.now())
                if (resetTracker) nextTrackers[merged.id] = resetTracker
                merged.trackerState = resetTracker
              }
              const crowdInfo = computeEffectiveTripCrowd(merged, state.crowdReportsByTrip, Date.now())
              updatedTrips[tripIndex] = {
                ...merged,
                effective_crowd: crowdInfo.level,
                crowd_source: crowdInfo.source,
                crowd_report_count: crowdInfo.recentReportCount,
              }
              return { trips: updatedTrips, trackerByTrip: nextTrackers }
            })
          }
        }
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'crowd_reports' },
        (payload) => {
          const newRep = payload.new
          if (!newRep?.trip_id) return
          set((state) => {
            const existing = state.crowdReportsByTrip[newRep.trip_id] || []
            const updatedReports = {
              ...state.crowdReportsByTrip,
              [newRep.trip_id]: [newRep, ...existing].slice(0, 50),
            }
            const updatedTrips = state.trips.map((t) => {
              if (t.id !== newRep.trip_id) return t
              const crowdInfo = computeEffectiveTripCrowd(t, updatedReports, Date.now())
              return {
                ...t,
                effective_crowd: crowdInfo.level,
                crowd_source: crowdInfo.source,
                crowd_report_count: crowdInfo.recentReportCount,
              }
            })
            return { crowdReportsByTrip: updatedReports, trips: updatedTrips }
          })
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          set({ isReconnecting: false })
        } else if (status === 'TIMED_OUT' || status === 'CHANNEL_ERROR') {
          set({ isReconnecting: true })
        }
      })

    set({ channel, pollTimer, staleTimer })
  },

  unsubscribe: () => {
    const count = Math.max(0, get().subscriberCount - 1)
    set({ subscriberCount: count })

    if (count === 0 && get().channel) {
      supabase.removeChannel(get().channel)
      clearInterval(get().pollTimer)
      clearInterval(get().staleTimer)
      set({ channel: null, pollTimer: null, staleTimer: null })
    }
  },

  resetStore: () => {
    if (get().channel) {
      supabase.removeChannel(get().channel)
    }
    clearInterval(get().pollTimer)
    clearInterval(get().staleTimer)
    set({
      trips: [],
      trackerByTrip: {},
      detourByTrip: {},
      speedsByTrip: {},
      positionsByTrip: {},
      crowdReportsByTrip: {},
      selectedTripId: null,
      isReconnecting: false,
      subscriberCount: 0,
      channel: null,
      pollTimer: null,
      staleTimer: null,
    })
  },

  reportCrowd: async (tripId, level) => {
    const normLevel = normalizeCrowdLevel(level)
    if (!normLevel) {
      return { success: false, rateLimited: false, error: new Error('Invalid crowd level') }
    }
    const { error } = await supabase.rpc('report_crowd', {
      p_trip: tripId,
      p_level: normLevel,
    })

    if (error) {
      const msg = (error.message || '').toLowerCase()
      return {
        success: false,
        rateLimited: msg.includes('rate_limited'),
        error,
      }
    }

    // Optimistically update local crowd report list and recompute effective crowd
    const nowIso = new Date().toISOString()
    set((state) => {
      const existing = state.crowdReportsByTrip[tripId] || []
      const updatedReports = {
        ...state.crowdReportsByTrip,
        [tripId]: [{ trip_id: tripId, level: normLevel, created_at: nowIso }, ...existing].slice(0, 50),
      }
      const updatedTrips = state.trips.map((t) => {
        if (t.id !== tripId) return t
        const crowdInfo = computeEffectiveTripCrowd(t, updatedReports, Date.now())
        return {
          ...t,
          crowd_level: crowdInfo.level === 'unknown' ? t.crowd_level : crowdInfo.level,
          effective_crowd: crowdInfo.level,
          crowd_source: crowdInfo.source,
          crowd_report_count: crowdInfo.recentReportCount,
        }
      })
      return { crowdReportsByTrip: updatedReports, trips: updatedTrips }
    })

    return { success: true, rateLimited: false, error: null }
  },
}))
