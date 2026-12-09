import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  fetchDrivingRoute,
  fetchWalkingRoute,
  snapToRoad,
  getRoutePath,
  getRoutePathSync,
  resetRoutingCaches,
} from '../roadRouting'

// Mock localStorage for node test runner
const store = new Map()
const localStorageMock = {
  getItem: vi.fn((key) => store.get(key) || null),
  setItem: vi.fn((key, value) => store.set(key, String(value))),
  removeItem: vi.fn((key) => store.delete(key)),
  clear: vi.fn(() => store.clear()),
}
globalThis.localStorage = localStorageMock

describe('Road Routing (OSRM Integration & Fallback)', () => {
  const sampleWaypoints = [
    { lat: 15.3647, lng: 75.1240 },
    { lat: 15.3700, lng: 75.1300 },
  ]

  beforeEach(() => {
    localStorageMock.clear()
    resetRoutingCaches()
    vi.restoreAllMocks()
  })

  afterEach(() => {
    localStorageMock.clear()
    resetRoutingCaches()
  })

  it('calculates fallback straight-line route with isApproximate when OSRM fails or times out', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('Network error'))

    const result = await fetchDrivingRoute(sampleWaypoints)
    expect(result.isApproximate).toBe(true)
    expect(result.polyline).toHaveLength(2)
    expect(result.polyline[0]).toEqual([15.3647, 75.1240])
    expect(result.polyline[1]).toEqual([15.3700, 75.1300])
  })

  it('fetches driving road geometry from OSRM and converts coordinates to Leaflet [lat, lng]', async () => {
    const mockOsmResponse = {
      code: 'Ok',
      routes: [
        {
          geometry: {
            type: 'LineString',
            coordinates: [
              [75.1240, 15.3647],
              [75.1270, 15.3670],
              [75.1300, 15.3700],
            ],
          },
          distance: 1200,
          duration: 180,
        },
      ],
    }

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockOsmResponse,
    })

    const result = await fetchDrivingRoute(sampleWaypoints)
    expect(result.isApproximate).toBe(false)
    expect(result.polyline).toHaveLength(3)
    // Converted to [lat, lng]
    expect(result.polyline[0]).toEqual([15.3647, 75.1240])
    expect(result.polyline[1]).toEqual([15.3670, 75.1270])
    expect(result.polyline[2]).toEqual([15.3700, 75.1300])
  })

  it('caches driving route in localStorage to avoid hitting free OSRM server repeatedly', async () => {
    const mockOsmResponse = {
      code: 'Ok',
      routes: [
        {
          geometry: {
            type: 'LineString',
            coordinates: [
              [75.1240, 15.3647],
              [75.1300, 15.3700],
            ],
          },
          distance: 1000,
          duration: 120,
        },
      ],
    }

    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockOsmResponse,
    })
    globalThis.fetch = fetchSpy

    // First call
    const res1 = await fetchDrivingRoute(sampleWaypoints)
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    // Second call with same coordinates should read from localStorage cache
    const res2 = await fetchDrivingRoute(sampleWaypoints)
    expect(fetchSpy).toHaveBeenCalledTimes(1) // Still 1!
    expect(res2.polyline).toEqual(res1.polyline)
  })

  it('calculates walking route duration at 80 meters per minute and derives midpoint for badge', async () => {
    const mockFootResponse = {
      code: 'Ok',
      routes: [
        {
          geometry: {
            type: 'LineString',
            coordinates: [
              [75.1240, 15.3647],
              [75.1250, 15.3655],
              [75.1260, 15.3663],
            ],
          },
          distance: 400, // 400 meters / 80 m/min = 5 min
          duration: 300,
        },
      ],
    }

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockFootResponse,
    })

    const from = { lat: 15.3647, lng: 75.1240 }
    const to = { lat: 15.3663, lng: 75.1260 }

    const walk = await fetchWalkingRoute(from, to)
    expect(walk.distanceMeters).toBe(400)
    expect(walk.walkMinutes).toBe(5)
    expect(walk.midpoint).toBeDefined()
    expect(walk.polyline).toHaveLength(3)
  })

  it('snaps a stop point to nearest road coordinate via OSRM nearest service', async () => {
    const mockNearestResponse = {
      code: 'Ok',
      waypoints: [
        {
          location: [75.12405, 15.36475],
        },
      ],
    }

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => mockNearestResponse,
    })

    const snapped = await snapToRoad(15.3647, 75.1240)
    expect(snapped.lat).toBe(15.36475)
    expect(snapped.lng).toBe(75.12405)
  })

  it('uses straight-line x 1.3 and Math.ceil(m/80) when OSRM foot routing is unreachable', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('OSRM foot down'))

    const from = { lat: 15.3575, lng: 75.1383 }
    const to = { lat: 15.3655, lng: 75.1383 } // ~889m straight -> *1.3 ~= 1156m -> ceil(1156/80) = 15 min
    const walk = await fetchWalkingRoute(from, to, { stopId: 'stop-fallback-1' })

    expect(walk.isApproximate).toBe(true)
    expect(walk.distanceMeters).toBeGreaterThan(1100)
    expect(walk.distanceMeters).toBeLessThan(1250)
    expect(walk.walkMinutes).toBe(Math.ceil(walk.distanceMeters / 80))
    expect(walk.isUnder100m).toBe(false)
  })

  it('throttles OSRM walking requests to at most 1 per stop per 30 seconds', async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        code: 'Ok',
        routes: [
          {
            geometry: {
              type: 'LineString',
              coordinates: [
                [75.1383, 15.3575],
                [75.1385, 15.3585],
              ],
            },
            distance: 240,
            duration: 180,
          },
        ],
      }),
    })
    globalThis.fetch = fetchSpy

    const stopPos = { lat: 15.3585, lng: 75.1385 }
    await fetchWalkingRoute({ lat: 15.3575, lng: 75.1383 }, stopPos, { stopId: 'stop-throttle' })
    // User shifts 15m within 30s
    const second = await fetchWalkingRoute({ lat: 15.35762, lng: 75.13835 }, stopPos, { stopId: 'stop-throttle' })

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(second.distanceMeters).toBe(240)
    expect(second.walkMinutes).toBe(3)
  })

  it('getRoutePath uses stored GeoJSON DB geometry first without calling OSRM, and detects inverted [lng,lat] arrays', async () => {
    const fetchSpy = vi.fn()
    globalThis.fetch = fetchSpy

    const routeGeoJson = {
      id: 'r-12',
      geometry: {
        type: 'LineString',
        coordinates: [
          [75.1383, 15.3575],
          [75.1180, 15.3810],
          [75.0849, 15.3617],
        ],
      },
    }
    const res1 = await getRoutePath(routeGeoJson, sampleWaypoints)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(res1.isApproximate).toBe(false)
    expect(res1.source).toBe('db')
    expect(res1.polyline[0]).toEqual([15.3575, 75.1383])

    // Inverted plain array [lng, lat]
    const routeInverted = {
      id: 'r-12-inv',
      geometry: [
        [75.1383, 15.3575],
        [75.1180, 15.3810],
      ],
    }
    const sync = getRoutePathSync(routeInverted, [
      { lat: 15.3575, lng: 75.1383 },
      { lat: 15.3810, lng: 75.1180 },
    ])
    expect(sync.isApproximate).toBe(false)
    expect(sync.polyline[0]).toEqual([15.3575, 75.1383])
  })

  it('getRoutePath persists OSRM geometry when signed in as admin', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        code: 'Ok',
        routes: [
          {
            geometry: {
              type: 'LineString',
              coordinates: [
                [75.1383, 15.3575],
                [75.1250, 15.3700],
                [75.1180, 15.3810],
              ],
            },
            distance: 4200,
          },
        ],
      }),
    })

    const persistMock = vi.fn().mockResolvedValue(undefined)
    const routeNoGeom = { id: 'r-admin-1', geometry: null }
    const res = await getRoutePath(
      routeNoGeom,
      [
        { lat: 15.3575, lng: 75.1383 },
        { lat: 15.3810, lng: 75.1180 },
      ],
      { isAdmin: true, persistRouteGeometry: persistMock }
    )

    expect(res.isApproximate).toBe(false)
    expect(res.polyline).toHaveLength(3)
    expect(persistMock).toHaveBeenCalledTimes(1)
    expect(persistMock.mock.calls[0][1].type).toBe('LineString')
    expect(persistMock.mock.calls[0][1].coordinates[0]).toEqual([75.1383, 15.3575])
  })

  it('ignores degenerate 6-point straight-line DB geometry for a 5-stop route and fetches OSRM', async () => {
    const fiveStops = [
      { lat: 15.3575, lng: 75.1383 },
      { lat: 15.3695, lng: 75.1265 },
      { lat: 15.3755, lng: 75.1220 },
      { lat: 15.3810, lng: 75.1180 },
      { lat: 15.3617, lng: 75.0849 },
    ]
    const routeWithStraightFallback = {
      id: 'r-12-degenerate',
      geometry: {
        type: 'LineString',
        coordinates: fiveStops.concat(fiveStops[4]).map((s) => [s.lng, s.lat]),
      },
    }

    const denseCoords = Array.from({ length: 20 }, (_, i) => [75.1383 - i * 0.002, 15.3575 + i * 0.001])
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        code: 'Ok',
        routes: [{ geometry: { type: 'LineString', coordinates: denseCoords }, distance: 8400 }],
      }),
    })

    const res = await getRoutePath(routeWithStraightFallback, fiveStops)
    expect(res.source).toBe('osrm')
    expect(res.isApproximate).toBe(false)
    expect(res.polyline).toHaveLength(20)
  })
})
