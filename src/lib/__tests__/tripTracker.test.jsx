import React from 'react'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { renderToString } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'

const mockRefs = vi.hoisted(() => ({
  data: { routes: [], stops: [], routeStops: [], schedules: [] },
  live: {
    trips: [],
    trackerByTrip: {},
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

import i18n from '@/i18n'
import {
  advanceTripTrackerState,
  createInitialTripTrackerState,
} from '../tripTracker'
import { calculateBusEta, resolveBoardingStop } from '../eta'
import { splitPolylineAtKm } from '../geo'
import { fetchOffRouteEtaDriving, resetRoutingCaches } from '../roadRouting'
import UserBusComparison from '@/features/passenger/components/UserBusComparison'

function extractVisibleText(html) {
  let text = html.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
  text = text.replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
  text = text.replace(/<[^>]+>/g, ' ')
  return text.replace(/\s+/g, ' ').trim()
}

describe('Task 5: Stateful Progress, Off-Route Hysteresis, Passed Stops & Turnaround', () => {
  // Route passing close to itself: Start (15.350, 75.130) -> Loop North -> Return close to start (15.3506, 75.130)
  const loopGeometry = [
    [15.3500, 75.1300], // 0 km (Stop 0)
    [15.3550, 75.1300], // ~0.55 km (Stop 1)
    [15.3650, 75.1300], // ~1.67 km
    [15.3750, 75.1400], // ~3.2 km (Stop 2)
    [15.3650, 75.1500], // ~4.7 km
    [15.3506, 75.1300], // ~7.2 km (Terminus, only ~66m away from Stop 0!)
  ]

  const loopStops = [
    { id: 'ls0', route_id: 'r-loop', stop_id: 's0', seq: 0, stop: { id: 's0', name_en: 'Start Hub', lat: 15.3500, lng: 75.1300 } },
    { id: 'ls1', route_id: 'r-loop', stop_id: 's1', seq: 1, stop: { id: 's1', name_en: 'Midtown', lat: 15.3550, lng: 75.1300 } },
    { id: 'ls2', route_id: 'r-loop', stop_id: 's2', seq: 2, stop: { id: 's2', name_en: 'North Circle', lat: 15.3750, lng: 75.1400 } },
    { id: 'ls3', route_id: 'r-loop', stop_id: 's3', seq: 3, stop: { id: 's3', name_en: 'Terminus Loop', lat: 15.3506, lng: 75.1300 } },
  ]

  // Linear city route (~5.5 km) for ETA / off-route / turnaround checks
  const cityGeometry = [
    [15.3500, 75.1300], // Stop 0 (~0 km)
    [15.3600, 75.1300], // Stop 1 (~1.11 km)
    [15.3700, 75.1300], // Stop 2 (~2.22 km)
    [15.3800, 75.1300], // Stop 3 (~3.33 km)
    [15.3900, 75.1300], // Stop 4 Terminus (~4.45 km)
  ]

  const cityStops = [
    { id: 'cs0', route_id: 'r12', stop_id: 's0', seq: 0, stop: { id: 's0', name_en: 'Chennamma Circle', lat: 15.3500, lng: 75.1300 } },
    { id: 'cs1', route_id: 'r12', stop_id: 's1', seq: 1, stop: { id: 's1', name_en: 'Vidyanagar', lat: 15.3600, lng: 75.1300 } },
    { id: 'cs2', route_id: 'r12', stop_id: 's2', seq: 2, stop: { id: 's2', name_en: 'Unkal Cross', lat: 15.3700, lng: 75.1300 } },
    { id: 'cs3', route_id: 'r12', stop_id: 's3', seq: 3, stop: { id: 's3', name_en: 'Unkal', lat: 15.3800, lng: 75.1300 } },
    { id: 'cs4', route_id: 'r12', stop_id: 's4', seq: 4, stop: { id: 's4', name_en: 'Airport', lat: 15.3900, lng: 75.1300 } },
  ]

  beforeEach(async () => {
    resetRoutingCaches()
    vi.restoreAllMocks()
    await i18n.changeLanguage('en')
  })

  it('windowed progress does not jump to the end when a looping route passes near itself', () => {
    const t0 = 1700000000000
    let state = createInitialTripTrackerState('trip-loop', 0)

    // Bus starts near Stop 0 (~40m north on outbound leg, ~30m from terminus leg!)
    state = advanceTripTrackerState(
      state,
      { lat: 15.3503, lng: 75.1300, updatedAt: new Date(t0).toISOString(), direction: 0 },
      { routeGeometry: loopGeometry, routeStops: loopStops }
    )
    // Bus advances slightly toward Stop 1
    state = advanceTripTrackerState(
      state,
      { lat: 15.3505, lng: 75.1300, updatedAt: new Date(t0 + 10000).toISOString(), direction: 0 },
      { routeGeometry: loopGeometry, routeStops: loopStops }
    )

    expect(state.lastOnRouteKm).toBeLessThan(0.5)
    expect(state.nextStop?.stop?.id).not.toBe('s3')
    expect(state.reachedTerminus).toBe(false)
  })

  it('rejects impossible jumps (> 80 km/h) on single bad update and accepts when two consecutive updates agree', () => {
    const t0 = 1700000000000
    let state = createInitialTripTrackerState('trip-city', 0)

    // Start at Stop 0 (0 km)
    state = advanceTripTrackerState(
      state,
      { lat: 15.3500, lng: 75.1300, updatedAt: new Date(t0).toISOString(), direction: 0 },
      { routeGeometry: cityGeometry, routeStops: cityStops }
    )
    expect(state.lastOnRouteKm).toBeCloseTo(0, 2)

    // 5 seconds later: GPS glitches +1.6 km ahead (> 1000 km/h!) inside 2km search window
    const glitchState = advanceTripTrackerState(
      state,
      { lat: 15.3650, lng: 75.1300, updatedAt: new Date(t0 + 5000).toISOString(), direction: 0 },
      { routeGeometry: cityGeometry, routeStops: cityStops }
    )
    expect(glitchState.isPositionSuspect).toBe(true)
    expect(glitchState.lastOnRouteKm).toBeCloseTo(0, 2) // Rejected, kept old progress!
    expect(glitchState.passedStopIds).not.toContain('s1')

    // 10 seconds later: 2nd consecutive update agrees near 1.68 km
    const agreedState = advanceTripTrackerState(
      glitchState,
      { lat: 15.3654, lng: 75.1300, updatedAt: new Date(t0 + 10000).toISOString(), direction: 0 },
      { routeGeometry: cityGeometry, routeStops: cityStops }
    )
    expect(agreedState.isPositionSuspect).toBe(false)
    expect(agreedState.lastOnRouteKm).toBeGreaterThan(1.5)
  })

  it('enters OFF_ROUTE after 3 far (>100m) updates, avoids flicker in 50-100m deadband, and rejoins after 3 near (<=50m) updates', () => {
    const t0 = 1700000000000
    let state = createInitialTripTrackerState('trip-hyst', 0)

    // Initial on-route fix at Stop 1 (~1.11 km)
    state = advanceTripTrackerState(
      state,
      { lat: 15.3600, lng: 75.1300, updatedAt: new Date(t0).toISOString(), direction: 0 },
      { routeGeometry: cityGeometry, routeStops: cityStops }
    )
    expect(state.routeState).toBe('ON_ROUTE')
    const savedProgressKm = state.lastOnRouteKm

    // 1st and 2nd far updates (~200m east): still ON_ROUTE, but progress frozen (>100m guard)
    state = advanceTripTrackerState(
      state,
      { lat: 15.3600, lng: 75.1320, updatedAt: new Date(t0 + 5000).toISOString(), direction: 0 },
      { routeGeometry: cityGeometry, routeStops: cityStops }
    )
    state = advanceTripTrackerState(
      state,
      { lat: 15.3650, lng: 75.1320, updatedAt: new Date(t0 + 10000).toISOString(), direction: 0 },
      { routeGeometry: cityGeometry, routeStops: cityStops }
    )
    expect(state.routeState).toBe('ON_ROUTE')

    // 3rd consecutive far update (>100m): enters OFF_ROUTE
    state = advanceTripTrackerState(
      state,
      { lat: 15.3750, lng: 75.1320, updatedAt: new Date(t0 + 15000).toISOString(), direction: 0 },
      { routeGeometry: cityGeometry, routeStops: cityStops }
    )
    expect(state.routeState).toBe('OFF_ROUTE')
    // Progress remains frozen at savedProgressKm and split uses savedProgressKm
    expect(state.lastOnRouteKm).toBe(savedProgressKm)

    // Noisy GPS in deadband (70m east = ~0.00065 deg lng) MUST NOT flicker back to ON_ROUTE
    state = advanceTripTrackerState(
      state,
      { lat: 15.3610, lng: 75.13065, updatedAt: new Date(t0 + 20000).toISOString(), direction: 0 },
      { routeGeometry: cityGeometry, routeStops: cityStops }
    )
    expect(state.routeState).toBe('OFF_ROUTE')

    // 2 near updates (<= 50m): still OFF_ROUTE
    state = advanceTripTrackerState(
      state,
      { lat: 15.3612, lng: 75.1301, updatedAt: new Date(t0 + 25000).toISOString(), direction: 0 },
      { routeGeometry: cityGeometry, routeStops: cityStops }
    )
    state = advanceTripTrackerState(
      state,
      { lat: 15.3614, lng: 75.1301, updatedAt: new Date(t0 + 30000).toISOString(), direction: 0 },
      { routeGeometry: cityGeometry, routeStops: cityStops }
    )
    expect(state.routeState).toBe('OFF_ROUTE')

    // 3rd consecutive near update: REJOINED (ON_ROUTE)
    state = advanceTripTrackerState(
      state,
      { lat: 15.3616, lng: 75.1301, updatedAt: new Date(t0 + 35000).toISOString(), direction: 0 },
      { routeGeometry: cityGeometry, routeStops: cityStops }
    )
    expect(state.routeState).toBe('ON_ROUTE')
    expect(state.wasRejoined).toBe(true)
  })

  it('uses real position & throttled OSRM/1.4x fallback for off-route ETA while freezing polyline split', async () => {
    const t0 = 1700000000000
    let state = createInitialTripTrackerState('trip-off', 0)

    state = advanceTripTrackerState(
      state,
      { lat: 15.3600, lng: 75.1300, updatedAt: new Date(t0).toISOString(), direction: 0 },
      { routeGeometry: cityGeometry, routeStops: cityStops }
    )
    for (let i = 1; i <= 3; i++) {
      state = advanceTripTrackerState(
        state,
        { lat: 15.3600, lng: 75.1450 + i * 0.0005, updatedAt: new Date(t0 + i * 5000).toISOString(), direction: 0 },
        { routeGeometry: cityGeometry, routeStops: cityStops }
      )
    }
    expect(state.routeState).toBe('OFF_ROUTE')

    // Split frozen at on-route km (~1.11 km)
    const split = splitPolylineAtKm(cityGeometry, state.lastOnRouteKm, 0)
    expect(split.coveredPath.length).toBeGreaterThanOrEqual(2)
    expect(split.splitPoint[0]).toBeCloseTo(15.3600, 3)

    // ETA from calculateBusEta uses real far bus position (approx)
    const farOffPos = { lat: 15.3600, lng: 75.1465, speed_kmh: 20 }
    const eta = calculateBusEta({
      busPosition: farOffPos,
      routeStops: cityStops,
      direction: 0,
      targetStopId: 's2',
      routeGeometry: cityGeometry,
      trackerState: state,
    })
    expect(eta.isOffRoute).toBe(true)
    expect(eta.isApproxEta).toBe(true)
    expect(eta.etaMinutes).toBeGreaterThan(1)

    // fetchOffRouteEtaDriving caches/throttles to 1 req per 15s and falls back to 1.4x cleanly
    const fetchSpy = vi.fn().mockRejectedValue(new Error('OSRM offline'))
    globalThis.fetch = fetchSpy
    const r1 = await fetchOffRouteEtaDriving(farOffPos, cityStops[2].stop, { tripId: 't-off-1', stopId: 's2', speedKmh: 20 })
    const r2 = await fetchOffRouteEtaDriving(farOffPos, cityStops[2].stop, { tripId: 't-off-1', stopId: 's2', speedKmh: 20 })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(r1.isApproximate).toBe(true)
    expect(r2.etaMinutes).toBe(r1.etaMinutes)
  })

  it('never un-passes passed stops, never computes ETA to a passed stop, and prevents premature terminus next', () => {
    const t0 = 1700000000000
    let state = createInitialTripTrackerState('trip-pass', 0)

    // Advance gradually along s0 -> s1 -> s2
    const points = [
      [15.3500, 75.1300],
      [15.3550, 75.1300],
      [15.3600, 75.1300], // at s1
      [15.3620, 75.1300], // >200m beyond s1 -> s0 and s1 PASSED
    ]
    points.forEach((pt, i) => {
      state = advanceTripTrackerState(
        state,
        { lat: pt[0], lng: pt[1], updatedAt: new Date(t0 + i * 60000).toISOString(), direction: 0 },
        { routeGeometry: cityGeometry, routeStops: cityStops }
      )
    })

    expect(state.passedStopIds).toContain('s0')
    expect(state.passedStopIds).toContain('s1')
    expect(state.nextStop?.stop?.id).toBe('s2')

    // Large backward GPS bounce back near s0 is ignored -> stops remain passed!
    const bounced = advanceTripTrackerState(
      state,
      { lat: 15.3510, lng: 75.1300, updatedAt: new Date(t0 + 300000).toISOString(), direction: 0 },
      { routeGeometry: cityGeometry, routeStops: cityStops }
    )
    expect(bounced.passedStopIds).toContain('s1')
    expect(bounced.nextStop?.stop?.id).toBe('s2')

    // calculateBusEta to PASSED s1 must return hasPassed: true and etaMinutes: null
    const passedEta = calculateBusEta({
      busPosition: { lat: 15.3620, lng: 75.1300, speed_kmh: 20 },
      routeStops: cityStops,
      direction: 0,
      targetStopId: 's1',
      routeGeometry: cityGeometry,
      trackerState: bounced,
    })
    expect(passedEta.hasPassed).toBe(true)
    expect(passedEta.etaMinutes).toBeNull()
    expect(passedEta.remainingKm).toBe(0)
  })

  it('banner suggests catchable ahead stop when boarding stop is passed, and flags far stops (>25 min walk)', () => {
    // Bus at 15.3620 (passed s0 and s1; next stop is s2 Unkal Cross)
    const busPos = { lat: 15.3620, lng: 75.1300, speed_kmh: 18 }
    const tracker = {
      routeState: 'ON_ROUTE',
      lastOnRouteKm: 1.33,
      passedStopIds: ['s0', 's1'],
      reachedTerminus: false,
      progressPercent: 30,
      stopStatuses: [
        { stopId: 's0', stop: cityStops[0].stop, status: 'PASSED' },
        { stopId: 's1', stop: cityStops[1].stop, status: 'PASSED' },
        { stopId: 's2', stop: cityStops[2].stop, status: 'NEXT' },
        { stopId: 's3', stop: cityStops[3].stop, status: 'UPCOMING' },
        { stopId: 's4', stop: cityStops[4].stop, status: 'UPCOMING' },
      ],
    }

    // 1. User searched s1 (PASSED) while standing 400m from s3 (bus ETA to s3 ~6+ min, walk to s3 ~5-6 min)
    // Standing right beside s3 (15.3792, 75.1305) -> walk to s3 ~ 110m (2 min walk), bus ETA to s3 (~2 km @ 18 km/h = ~7 min)
    const userNearS3 = { lat: 15.3792, lng: 75.1305 }
    const resolvedPassed = resolveBoardingStop({
      boardingStopId: 's1',
      tripRouteStops: cityStops,
      direction: 0,
      busPosition: busPos,
      userPosition: userNearS3,
      routeGeometry: cityGeometry,
      trackerState: tracker,
    })
    expect(resolvedPassed.boardingStopEta.hasPassed).toBe(true)
    expect(resolvedPassed.aheadCatchableStop?.stop?.id).toBe('s3')

    const tripMock = {
      id: 'trip-12',
      route_id: 'r12',
      direction: 0,
      status: 'active',
      trackerState: tracker,
      route: { id: 'r12', code: '12', name_en: 'Route 12', geometry: cityGeometry },
      position: busPos,
    }
    mockRefs.data = {
      routes: [tripMock.route],
      stops: cityStops.map((c) => c.stop),
      routeStops: cityStops,
      schedules: [{ route_id: 'r12', headway_min: 15 }],
    }
    mockRefs.live = {
      trips: [tripMock],
      trackerByTrip: { 'trip-12': tracker },
      speedsByTrip: {},
      positionsByTrip: {},
      selectedTripId: 'trip-12',
      setSelectedTripId: () => {},
    }

    const passedHtml = renderToString(
      <MemoryRouter>
        <UserBusComparison
          userPos={userNearS3}
          selectedTrip={tripMock}
          stops={mockRefs.data.stops}
          routeStops={cityStops}
          schedules={mockRefs.data.schedules}
          boardingStopId="s1"
        />
      </MemoryRouter>
    )
    const passedText = extractVisibleText(passedHtml)
    expect(passedText).toContain('This bus has already passed Vidyanagar')
    expect(passedText).toContain('Catch it at Unkal:')

    // 2. Far boarding stop > 25 min walk (e.g. Airport s4 is ~3km away from user near s1)
    const userNearS1 = { lat: 15.3600, lng: 75.1305 }
    const farHtml = renderToString(
      <MemoryRouter>
        <UserBusComparison
          userPos={userNearS1}
          selectedTrip={tripMock}
          stops={mockRefs.data.stops}
          routeStops={cityStops}
          schedules={mockRefs.data.schedules}
          boardingStopId="s4"
        />
      </MemoryRouter>
    )
    const farText = extractVisibleText(farHtml)
    expect(farText).toContain('This stop is far from you')
    expect(farText).not.toContain('You will miss this bus')
  })

  it('handles terminus arrival and resets stop statuses on deliberate direction change', () => {
    const t0 = 1700000000000
    let state = createInitialTripTrackerState('trip-turn', 0)

    // Ride linearly through all stops to terminus s4 (at reasonable speed ~40 km/h across 90s gaps)
    cityStops.forEach((rs, idx) => {
      state = advanceTripTrackerState(
        state,
        {
          lat: rs.stop.lat,
          lng: rs.stop.lng,
          updatedAt: new Date(t0 + idx * 120000).toISOString(),
          direction: 0,
        },
        { routeGeometry: cityGeometry, routeStops: cityStops }
      )
    })

    expect(state.reachedTerminus).toBe(true)
    expect(state.progressPercent).toBe(100)

    const termEta = calculateBusEta({
      busPosition: { lat: 15.3900, lng: 75.1300, speed_kmh: 0 },
      routeStops: cityStops,
      direction: 0,
      routeGeometry: cityGeometry,
      trackerState: state,
    })
    expect(termEta.reachedTerminus).toBe(true)
    expect(termEta.etaMinutes).toBeNull()

    // Switch to direction 1 (return trip Airport -> Chennamma Circle): resets progress & stop statuses!
    let returnState = advanceTripTrackerState(
      state,
      {
        lat: 15.3900,
        lng: 75.1300,
        updatedAt: new Date(t0 + 600000).toISOString(),
        direction: 1,
      },
      { routeGeometry: cityGeometry, routeStops: cityStops }
    )
    expect(returnState.direction).toBe(1)
    expect(returnState.reachedTerminus).toBe(false)
    expect(returnState.lastOnRouteKm).toBeCloseTo(0, 2)

    // Depart s4 heading toward s3 -> s4 marks PASSED and nextStop becomes s3
    returnState = advanceTripTrackerState(
      returnState,
      {
        lat: 15.3885,
        lng: 75.1300,
        updatedAt: new Date(t0 + 660000).toISOString(),
        direction: 1,
      },
      { routeGeometry: cityGeometry, routeStops: cityStops }
    )
    expect(returnState.passedStopIds).toContain('s4')
    expect(returnState.nextStop?.stop?.id).toBe('s3')
  })
})
