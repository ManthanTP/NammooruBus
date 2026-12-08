import { describe, it, expect } from 'vitest'
import {
  computeMovingAverageSpeed,
  resolveBusSpeed,
  calculateBusEta,
  getDirectedStops,
  MIN_SPEED_KMH,
  MAX_SPEED_KMH,
  DEFAULT_CITY_SPEED_KMH,
} from '../eta'
import { computeWalkTime, splitPolylineAtPoint } from '../geo'

describe('eta calculations', () => {
  it('clamps moving average speed to [8, 30] km/h', () => {
    expect(computeMovingAverageSpeed([])).toBe(17)
    expect(computeMovingAverageSpeed([2, 4, 3])).toBe(MIN_SPEED_KMH)
    expect(computeMovingAverageSpeed([45, 60, 50])).toBe(MAX_SPEED_KMH)
    expect(computeMovingAverageSpeed([18, 22, 20])).toBe(20)
  })

  it('inverts stops sequence for reverse direction (direction 1)', () => {
    const stops = [
      { id: 'S1', seq: 0 },
      { id: 'S2', seq: 1 },
      { id: 'S3', seq: 2 },
    ]
    const forward = getDirectedStops(stops, 0)
    expect(forward[0].id).toBe('S1')
    expect(forward[2].id).toBe('S3')

    const reverse = getDirectedStops(stops, 1)
    expect(reverse[0].id).toBe('S3')
    expect(reverse[2].id).toBe('S1')
  })

  it('detects next stop and computes ETA correctly', () => {
    const routeStops = [
      { id: 'S1', stop: { id: 'S1', lat: 15.3524, lng: 75.1388 }, seq: 0 },
      { id: 'S2', stop: { id: 'S2', lat: 15.3617, lng: 75.1437 }, seq: 1 },
      { id: 'S3', stop: { id: 'S3', lat: 15.3685, lng: 75.1505 }, seq: 2 },
    ]

    const busPos = { lat: 15.357, lng: 75.141 }
    const res = calculateBusEta({
      busPosition: busPos,
      routeStops,
      direction: 0,
      targetStopId: 'S3',
      speedHistory: [20],
    })

    expect(res.hasPassed).toBe(false)
    expect(res.nextStop?.stop?.id).toBe('S2')
    expect(res.remainingKm).toBeGreaterThan(0)
    expect(res.etaMinutes).toBeGreaterThanOrEqual(1)
  })

  it('flags hasPassed as true when bus is past the target stop', () => {
    const routeStops = [
      { id: 'S1', stop: { id: 'S1', lat: 15.3524, lng: 75.1388 }, seq: 0 },
      { id: 'S2', stop: { id: 'S2', lat: 15.3617, lng: 75.1437 }, seq: 1 },
      { id: 'S3', stop: { id: 'S3', lat: 15.3685, lng: 75.1505 }, seq: 2 },
    ]

    const busPos = { lat: 15.368, lng: 75.150 }
    const res = calculateBusEta({
      busPosition: busPos,
      routeStops,
      direction: 0,
      targetStopId: 'S1',
      speedHistory: [20],
    })

    expect(res.hasPassed).toBe(true)
    expect(res.etaMinutes).toBeNull()
  })

  describe('Task 1.1: fake / missing speed & mock GPS handling', () => {
    const routeStops = [
      { id: 'S1', stop: { id: 'S1', lat: 15.3524, lng: 75.1388 }, seq: 0 },
      { id: 'S2', stop: { id: 'S2', lat: 15.3617, lng: 75.1437 }, seq: 1 },
      { id: 'S3', stop: { id: 'S3', lat: 15.3685, lng: 75.1505 }, seq: 2 },
    ]

    it('handles speed 0, null, NaN, and undefined without producing NaN or 0 km/h', () => {
      for (const badSpeed of [0, null, NaN, undefined]) {
        const speedRes = resolveBusSpeed({ reportedSpeedKmh: badSpeed })
        expect(speedRes.etaSpeedKmh).toBe(DEFAULT_CITY_SPEED_KMH)
        expect(speedRes.isRealSpeed).toBe(false)
        expect(speedRes.displaySpeedKmh).toBeNull()

        const eta = calculateBusEta({
          busPosition: { lat: 15.357, lng: 75.141, speed_kmh: badSpeed },
          routeStops,
          direction: 0,
        })
        expect(Number.isFinite(eta.etaMinutes)).toBe(true)
        expect(eta.etaMinutes).toBeGreaterThanOrEqual(1)
        expect(Number.isFinite(eta.remainingKm)).toBe(true)
        expect(eta.displaySpeedKmh).toBeNull()
      }
    })

    it('treats tiny GPS jitter as stationary (hides speed, computes ETA with 20 km/h)', () => {
      const t0 = Date.now() - 20000
      const t1 = Date.now() - 10000
      const t2 = Date.now()
      const positionHistory = [
        { lat: 15.35700, lng: 75.14100, updated_at: new Date(t0).toISOString() },
        { lat: 15.35701, lng: 75.14101, updated_at: new Date(t1).toISOString() },
        { lat: 15.35702, lng: 75.14101, updated_at: new Date(t2).toISOString() },
      ]

      const speedRes = resolveBusSpeed({ reportedSpeedKmh: 0, positionHistory })
      expect(speedRes.isStationary).toBe(true)
      expect(speedRes.isRealSpeed).toBe(false)
      expect(speedRes.displaySpeedKmh).toBeNull()
      expect(speedRes.etaSpeedKmh).toBe(20)
    })

    it('computes real speed from a mock GPS jump across updates and clamps for ETA', () => {
      const t0 = Date.now() - 60000
      const t1 = Date.now()
      // ~500m jump in 60s -> ~30 km/h
      const positionHistory = [
        { lat: 15.3524, lng: 75.1388, updated_at: new Date(t0).toISOString() },
        { lat: 15.3569, lng: 75.1388, updated_at: new Date(t1).toISOString() },
      ]

      const speedRes = resolveBusSpeed({ reportedSpeedKmh: 0, positionHistory })
      expect(speedRes.isRealSpeed).toBe(true)
      expect(speedRes.displaySpeedKmh).toBeGreaterThan(25)
      expect(speedRes.etaSpeedKmh).toBeGreaterThanOrEqual(MIN_SPEED_KMH)
      expect(speedRes.etaSpeedKmh).toBeLessThanOrEqual(MAX_SPEED_KMH)
    })

    it('computes walk time at 4.8 km/h rounded up and flags under 100m', () => {
      const shortWalk = computeWalkTime({ lat: 15.3524, lng: 75.1388 }, { lat: 15.3529, lng: 75.1388 })
      expect(shortWalk.distanceMeters).toBeLessThan(100)
      expect(shortWalk.isUnder100m).toBe(true)
      expect(shortWalk.walkMinutes).toBe(1)

      const longerWalk = computeWalkTime({ lat: 15.3524, lng: 75.1388 }, { lat: 15.357, lng: 75.1388 })
      expect(longerWalk.distanceMeters).toBeGreaterThan(400)
      expect(longerWalk.isUnder100m).toBe(false)
      expect(longerWalk.walkMinutes).toBe(Math.ceil(longerWalk.distanceMeters / 80))
    })

    it('splits route polyline into covered behind and remaining ahead at bus position', () => {
      const geom = [
        [15.350, 75.130],
        [15.360, 75.140],
        [15.370, 75.150],
      ]
      const split = splitPolylineAtPoint(geom, { lat: 15.360, lng: 75.140 }, 0)
      expect(split.coveredPath.length).toBeGreaterThanOrEqual(2)
      expect(split.remainingPath.length).toBeGreaterThanOrEqual(2)
      expect(split.remainingPath[split.remainingPath.length - 1]).toEqual([15.370, 75.150])
    })
  })
})
