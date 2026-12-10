import React from 'react'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderToString } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'

const mockRefs = vi.hoisted(() => ({
  data: { routes: [], stops: [], routeStops: [], schedules: [] },
  live: {
    trips: [],
    trackerByTrip: {},
    detourByTrip: {},
    speedsByTrip: {},
    positionsByTrip: {},
    selectedTripId: null,
    setSelectedTripId: () => {},
  },
}))

vi.mock('@/store/dataStore', () => ({
  useDataStore: () => mockRefs.data,
}))

vi.mock('@/store/liveStore', () => ({
  useLiveStore: () => mockRefs.live,
}))

import '@/i18n'
import {
  updateOffRouteDetour,
  getCachedDetour,
  computeSmoothedDetourEta,
  clearDetourForTrip,
  getEpisodeDetourMetrics,
  resetDetourCaches,
  DETOUR_RECALC_TIME_MS,
  DETOUR_LAST_GOOD_TTL_MS,
} from '../detourRouter'
import {
  advanceTripTrackerState,
  createInitialTripTrackerState,
} from '../tripTracker'
import { resolveBoardingStop } from '../eta'
import { buildTripReport, buildDriverTripsCsv, buildAdminTripsCsv } from '../tripReport'
import UserBusComparison from '@/features/passenger/components/UserBusComparison'

function extractVisibleText(html) {
  let text = html.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
  text = text.replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
  text = text.replace(/<[^>]+>/g, ' ')
  return text.replace(/\s+/g, ' ').trim()
}

function makeOsrmSuccess(coordsLngLat, distance = 1400, duration = 210) {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      code: 'Ok',
      routes: [
        {
          distance,
          duration,
          geometry: {
            type: 'LineString',
            coordinates: coordsLngLat,
          },
        },
      ],
    }),
  }
}

describe('Task 4: Off-Route Detour Routing, Smoothing, Backoff & Telemetry', () => {
  const savedGeometry = [
    [15.3500, 75.1300], // Stop 0
    [15.3600, 75.1300], // Stop 1 (~1.11 km north)
    [15.3700, 75.1300], // Stop 2 (~2.22 km north)
    [15.3850, 75.1300], // Stop 3 Terminus (~3.89 km north)
  ]

  const routeStops = [
    { id: 'rs0', route_id: 'r1', stop_id: 's0', seq: 1, dist_km: 0, stop: { id: 's0', name_en: 'Origin', lat: 15.3500, lng: 75.1300 } },
    { id: 'rs1', route_id: 'r1', stop_id: 's1', seq: 2, dist_km: 1.11, stop: { id: 's1', name_en: 'Unkal Cross', lat: 15.3600, lng: 75.1300 } },
    { id: 'rs2', route_id: 'r1', stop_id: 's2', seq: 3, dist_km: 1.11, stop: { id: 's2', name_en: 'Vidyanagar', lat: 15.3700, lng: 75.1300 } },
    { id: 'rs3', route_id: 'r1', stop_id: 's3', seq: 4, dist_km: 1.67, stop: { id: 's3', name_en: 'Airport', lat: 15.3850, lng: 75.1300 } },
  ]

  let originalFetch

  beforeEach(() => {
    resetDetourCaches()
    originalFetch = globalThis.fetch
    mockRefs.data = { routes: [{ id: 'r1', code: '12', geometry: savedGeometry }], stops: routeStops.map((r) => r.stop), routeStops, schedules: [] }
    mockRefs.live = {
      trips: [],
      trackerByTrip: {},
      detourByTrip: {},
      speedsByTrip: {},
      positionsByTrip: {},
      selectedTripId: null,
      setSelectedTripId: () => {},
    }
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.restoreAllMocks()
  })

  it('reuses & trims cached detour within 40m and respects 150m movement + 20s/15s OSRM throttle', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeOsrmSuccess(
        [
          [75.1340, 15.3550],
          [75.1330, 15.3580],
          [75.1300, 15.3600],
        ],
        900,
        140
      )
    )
    globalThis.fetch = fetchMock

    const t0 = 1_000_000
    // Initial off-route request
    const d1 = await updateOffRouteDetour({
      tripId: 'trip-1',
      busPos: { lat: 15.3550, lng: 75.1340 },
      nextStop: routeStops[1].stop,
      nextStopKm: 1.11,
      routeGeometry: savedGeometry,
      lastOnRouteKm: 0.4,
      nowMs: t0,
    })
    expect(d1.isFallbackStraight).toBe(false)
    expect(d1.distanceMeters).toBe(900)
    const initialCalls = fetchMock.mock.calls.length
    expect(initialCalls).toBeGreaterThanOrEqual(1)

    // Move slightly along the same cached detour (within 40m of detour line) -> reuses & trims with 0 extra OSRM calls
    const d2 = await updateOffRouteDetour({
      tripId: 'trip-1',
      busPos: { lat: 15.3565, lng: 75.1335 }, // very close to first segment
      nextStop: routeStops[1].stop,
      nextStopKm: 1.11,
      routeGeometry: savedGeometry,
      lastOnRouteKm: 0.4,
      nowMs: t0 + 8_000,
    })
    expect(d2.fromCacheTrim).toBe(true)
    expect(d2.distanceMeters).toBeLessThan(900)
    expect(fetchMock.mock.calls.length).toBe(initialCalls)

    // Move > 150m away from detour path, but ONLY 10s elapsed (< 15s min cooldown & < 20s trigger) -> still NO OSRM call
    await updateOffRouteDetour({
      tripId: 'trip-1',
      busPos: { lat: 15.3550, lng: 75.1370 }, // ~320m away from previous detour
      nextStop: routeStops[1].stop,
      nextStopKm: 1.11,
      routeGeometry: savedGeometry,
      lastOnRouteKm: 0.4,
      nowMs: t0 + 10_000,
    })
    expect(fetchMock.mock.calls.length).toBe(initialCalls)

    // Move > 150m away AND >= 20s elapsed (> DETOUR_RECALC_TIME_MS & > DETOUR_MIN_COOLDOWN_MS) -> recalculates!
    fetchMock.mockResolvedValue(
      makeOsrmSuccess(
        [
          [75.1375, 15.3552],
          [75.1300, 15.3600],
        ],
        1250,
        180
      )
    )
    const d3 = await updateOffRouteDetour({
      tripId: 'trip-1',
      busPos: { lat: 15.3552, lng: 75.1375 },
      nextStop: routeStops[1].stop,
      nextStopKm: 1.11,
      routeGeometry: savedGeometry,
      lastOnRouteKm: 0.4,
      nowMs: t0 + DETOUR_RECALC_TIME_MS + 1000,
    })
    expect(fetchMock.mock.calls.length).toBeGreaterThan(initialCalls)
    expect(d3.distanceMeters).toBe(1250)
  })

  it('compares direct Option A vs rejoin Option B and picks shorter detour silently', async () => {
    // Bus at (15.354, 75.133) with rejoin earlier on route (~15.356, 75.130) then saved route up to Stop 2 (15.370, 75.130)
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      // Option A destination is Stop 2 (75.130000,15.370000) -> make it longer (2600m)
      if (url.includes('75.130000,15.370000')) {
        return makeOsrmSuccess([[75.1330, 15.3540], [75.1300, 15.3700]], 2600, 360)
      }
      // Option B calls rejoin coord (~75.130, 15.354) which is short (350m + ~1770m remaining saved < 2600m)
      return makeOsrmSuccess([[75.1330, 15.3540], [75.1300, 15.3540]], 350, 45)
    })
    globalThis.fetch = fetchMock

    const res = await updateOffRouteDetour({
      tripId: 'trip-opt-b',
      busPos: { lat: 15.3540, lng: 75.1330 },
      nextStop: routeStops[2].stop,
      nextStopKm: 2.22,
      routeGeometry: savedGeometry,
      lastOnRouteKm: 0.1,
      nowMs: 2_000_000,
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(res.mode).toBe('rejoin')
    expect(res.distanceMeters).toBeLessThan(2600)
  })

  it('computes ETA from detour distance / clamped speed and smooths over last 3 samples', () => {
    const e1 = computeSmoothedDetourEta({
      tripId: 'trip-eta',
      stopId: 's2',
      distanceMeters: 1500, // 1.5km @ 15km/h = 6 min
      clampedSpeedKmh: 15,
      hasSpeed: true,
    })
    expect(e1).toBe(6)

    // Sudden GPS jitter spike -> 1.5km @ 8km/h = 11.25 min -> avg(6, 11.25) = 8.6 -> 9
    const e2 = computeSmoothedDetourEta({
      tripId: 'trip-eta',
      stopId: 's2',
      distanceMeters: 1500,
      clampedSpeedKmh: 8,
      hasSpeed: true,
    })
    expect(e2).toBe(9)

    // Next update 1.5km @ 15km/h = 6 min -> avg(6, 11.25, 6) = 7.75 -> 8
    const e3 = computeSmoothedDetourEta({
      tripId: 'trip-eta',
      stopId: 's2',
      distanceMeters: 1500,
      clampedSpeedKmh: 15,
      hasSpeed: true,
    })
    expect(e3).toBe(8)
  })

  it('keeps last good detour up to 60s on HTTP 429 / failure with exponential backoff (15s, 30s, 60s), then falls back to straight 1.4x line', async () => {
    const t0 = 5_000_000
    const fetchMock = vi.fn().mockResolvedValueOnce(
      makeOsrmSuccess([[75.1350, 15.3550], [75.1300, 15.3600]], 1100, 150)
    )
    globalThis.fetch = fetchMock

    // 1. Seed a good detour
    const good = await updateOffRouteDetour({
      tripId: 'trip-err',
      busPos: { lat: 15.3550, lng: 75.1350 },
      nextStop: routeStops[1].stop,
      nowMs: t0,
    })
    expect(good.isFallbackStraight).toBe(false)
    expect(good.distanceMeters).toBe(1100)

    // 2. Bus moves far off cached detour after 25s, OSRM returns HTTP 429 -> retains last good (<= 60s) & schedules +15s backoff
    fetchMock.mockResolvedValueOnce({ ok: false, status: 429 })
    const duringErr1 = await updateOffRouteDetour({
      tripId: 'trip-err',
      busPos: { lat: 15.3560, lng: 75.1400 },
      nextStop: routeStops[1].stop,
      nowMs: t0 + 25_000,
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(duringErr1.isFallbackStraight).toBe(false)
    expect(duringErr1.distanceMeters).toBe(1100)
    expect(getEpisodeDetourMetrics('trip-err').osrmFailures).toBe(1)

    // 3. Inside 15s backoff window (at t0 + 35_000) -> does NOT call OSRM
    await updateOffRouteDetour({
      tripId: 'trip-err',
      busPos: { lat: 15.3565, lng: 75.1410 },
      nextStop: routeStops[1].stop,
      nowMs: t0 + 35_000,
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    // 4. After 15s backoff expires (at t0 + 42_000, still < 60s lastGood TTL), OSRM rejects -> 2nd error sets 30s backoff (until t0 + 72_000)
    fetchMock.mockRejectedValueOnce(new Error('Network down'))
    const duringErr2 = await updateOffRouteDetour({
      tripId: 'trip-err',
      busPos: { lat: 15.3568, lng: 75.1420 },
      nextStop: routeStops[1].stop,
      nowMs: t0 + 42_000,
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(duringErr2.isFallbackStraight).toBe(false)
    expect(getEpisodeDetourMetrics('trip-err').osrmFailures).toBe(2)

    // 5. At t0 + 55_000 (inside 30s backoff) -> STILL throttled, no fetch call
    await updateOffRouteDetour({
      tripId: 'trip-err',
      busPos: { lat: 15.3570, lng: 75.1430 },
      nextStop: routeStops[1].stop,
      nowMs: t0 + 55_000,
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)

    // 6. After 60s retention window expires & 3rd failure hits -> drops to straight 1.4x dotted fallback & 60s backoff
    fetchMock.mockRejectedValueOnce(new Error('Timeout'))
    const expiredFallback = await updateOffRouteDetour({
      tripId: 'trip-err',
      busPos: { lat: 15.3575, lng: 75.1440 },
      nextStop: routeStops[1].stop,
      nowMs: t0 + DETOUR_LAST_GOOD_TTL_MS + 15_000,
    })
    expect(expiredFallback.isFallbackStraight).toBe(true)
    expect(expiredFallback.mode).toBe('fallback')
    expect(expiredFallback.distanceMeters).toBeGreaterThan(0)
  })

  it('does not flood OSRM when mock GPS sends rapid jumping coordinates', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      makeOsrmSuccess([[75.1350, 15.3550], [75.1300, 15.3600]], 950, 120)
    )
    globalThis.fetch = fetchMock

    const t0 = 8_000_000
    for (let i = 0; i < 12; i++) {
      // Rapid 500m mock jumps every 1 second
      await updateOffRouteDetour({
        tripId: 'trip-jump',
        busPos: { lat: 15.3550 + i * 0.005, lng: 75.1350 + i * 0.005 },
        nextStop: routeStops[1].stop,
        nowMs: t0 + i * 1000,
      })
    }
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('marks next stop PASSED within 60m while OFF_ROUTE, never backtracks past skipped stops, and REJOINED removes detour keeping stop statuses', async () => {
    let state = createInitialTripTrackerState(0)
    const opts = { routeGeometry: savedGeometry, routeStops }
    const baseMs = 10_000_000

    // Go OFF_ROUTE (>100m east) x3 updates
    state = advanceTripTrackerState(state, { lat: 15.3550, lng: 75.1340, updatedAt: new Date(baseMs).toISOString() }, opts)
    state = advanceTripTrackerState(state, { lat: 15.3570, lng: 75.1340, updatedAt: new Date(baseMs + 5000).toISOString() }, opts)
    state = advanceTripTrackerState(state, { lat: 15.3590, lng: 75.1340, updatedAt: new Date(baseMs + 10000).toISOString() }, opts)
    expect(state.routeState).toBe('OFF_ROUTE')

    // Approach within 40m (< 60m) of Stop 1 (15.3600, 75.1300) and then move north beyond it while off-route path
    state = advanceTripTrackerState(
      state,
      { lat: 15.3603, lng: 75.1302, updatedAt: new Date(baseMs + 25000).toISOString() },
      opts
    )
    expect(state.passedStopIds).toContain('s1')

    // Move further north past Stop 1 -> s1 stays passed, s2 (Vidyanagar) becomes target
    state = advanceTripTrackerState(
      state,
      { lat: 15.3640, lng: 75.1335, updatedAt: new Date(baseMs + 45000).toISOString() },
      opts
    )
    expect(state.passedStopIds).toContain('s1')

    // Seed detour & then REJOIN saved route within 50m x3 updates -> detour clears, passedStopIds kept
    globalThis.fetch = vi.fn().mockResolvedValue(
      makeOsrmSuccess([[75.1335, 15.3640], [75.1300, 15.3700]], 800, 100)
    )
    const dActive = await updateOffRouteDetour({
      tripId: 'trip-rejoin',
      busPos: { lat: 15.3640, lng: 75.1335 },
      nextStop: routeStops[2].stop,
      nowMs: baseMs + 45000,
    })
    expect(dActive.distanceMeters).toBe(800)

    state = advanceTripTrackerState(state, { lat: 15.3650, lng: 75.1301, updatedAt: new Date(baseMs + 55000).toISOString() }, opts)
    state = advanceTripTrackerState(state, { lat: 15.3660, lng: 75.1301, updatedAt: new Date(baseMs + 60000).toISOString() }, opts)
    state = advanceTripTrackerState(state, { lat: 15.3670, lng: 75.1301, updatedAt: new Date(baseMs + 65000).toISOString() }, opts)
    expect(state.routeState).toBe('ON_ROUTE')
    expect(state.wasRejoined).toBe(true)
    expect(state.passedStopIds).toContain('s1')

    clearDetourForTrip('trip-rejoin')
    const afterClear = getCachedDetour('trip-rejoin', { lat: 15.3670, lng: 75.1301 }, routeStops[2].stop)
    expect(afterClear.mode).toBe('fallback')
  })

  it('picks a nearby ahead stop instead of far terminus and reports "No stop ahead of this bus is near you" if all ahead stops > 2km away', () => {
    const trip = {
      id: 'trip-board',
      route_id: 'r1',
      direction: 0,
      status: 'active',
      position: { lat: 15.3510, lng: 75.1300, speed_kmh: 20, updated_at: new Date().toISOString() },
    }
    const rsWithAirport = routeStops

    // Case A: User is ~150m from Unkal Cross (s1) and ~2.8km from Airport (s3) -> must choose Unkal Cross, NOT Airport
    const resNear = resolveBoardingStop({
      userPosition: { lat: 15.3605, lng: 75.1312 },
      busPosition: trip.position,
      tripRouteStops: rsWithAirport,
      routeGeometry: savedGeometry,
    })
    expect(resNear.boardingStop.id).toBe('s1')
    expect(resNear.noStopAheadNearUser).toBe(false)

    // Case B: User is 4.8km east of all route stops -> noStopAheadNearUser triggers & UI shows clear message without 60 min recommendation
    const farUser = { lat: 15.3700, lng: 75.1800 }
    const resFar = resolveBoardingStop({
      userPosition: farUser,
      busPosition: trip.position,
      tripRouteStops: rsWithAirport,
      routeGeometry: savedGeometry,
    })
    expect(resFar.noStopAheadNearUser).toBe(true)

    const html = renderToString(
      <MemoryRouter>
        <UserBusComparison
          userPos={farUser}
          selectedTrip={trip}
          stops={routeStops.map((r) => r.stop)}
          routeStops={rsWithAirport}
          schedules={[]}
        />
      </MemoryRouter>
    )
    const text = extractVisibleText(html)
    expect(text).toContain('No stop ahead of this bus is near you')
    expect(text).not.toContain('min walk vs')
  })

  it('includes detour_calculated, detour_distance_m and osrm_failures in tripReport and CSV exports', () => {
    const report = buildTripReport(
      {
        id: 't-rep',
        route_id: 'r1',
        status: 'ended',
        started_at: '2026-12-01T09:00:00.000Z',
        ended_at: '2026-12-01T09:40:00.000Z',
        distance_km: 8.5,
        route: { code: '12', name_en: 'Test Route' },
        bus: { reg_no: 'KA63H9686' },
      },
      [
        {
          id: 'ev1',
          event_type: 'off_route',
          created_at: '2026-12-01T09:10:00.000Z',
          ended_at: '2026-12-01T09:15:00.000Z',
          max_distance_m: 240,
          detour_calculated: true,
          detour_distance_m: 1350,
          osrm_failures: 1,
        },
      ],
      [],
      8.5
    )

    expect(report.offRouteCount).toBe(1)
    expect(report.detourCalculatedCount).toBe(1)
    expect(report.totalDetourMeters).toBe(1350)
    expect(report.totalOsrmFailures).toBe(1)

    const driverCsv = buildDriverTripsCsv([report])
    expect(driverCsv).toContain('Detour Distance (m)')
    expect(driverCsv).toContain('OSRM Failures')
    expect(driverCsv).toContain('1350')
    expect(driverCsv).toContain('detour 1350m')

    const adminCsv = buildAdminTripsCsv([report])
    expect(adminCsv).toContain('Detour Distance (m)')
    expect(adminCsv).toContain('OSRM Failures')
  })
})
