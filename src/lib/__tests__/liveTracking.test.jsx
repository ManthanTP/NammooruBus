import React from 'react'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { renderToString } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'

vi.mock('@/components/map/MapCard', () => ({
  default: () => null,
}))

const mockStoreRefs = vi.hoisted(() => ({
  data: { routes: [], stops: [], routeStops: [], schedules: [] },
  live: {
    trips: [],
    speedsByTrip: {},
    positionsByTrip: {},
    selectedTripId: null,
    setSelectedTripId: () => {},
    isReconnecting: false,
    reportCrowd: async () => ({ success: true }),
  },
  location: {
    position: null,
    accuracy: null,
    status: 'granted',
    start: () => {},
  },
}))

vi.mock('@/store/dataStore', () => ({
  useDataStore: () => mockStoreRefs.data,
}))

vi.mock('@/store/liveStore', () => ({
  useLiveStore: () => mockStoreRefs.live,
}))

vi.mock('@/store/locationStore', () => ({
  useLocationStore: () => mockStoreRefs.location,
}))

import i18n from '@/i18n'
import {
  snapStopsToPath,
  snapBusToPath,
  splitPolylineAtPoint,
  computeWalkTime,
  sampleRouteArrows,
} from '../geo'
import { resolveBoardingStop } from '../eta'
import LivePage from '@/features/passenger/pages/LivePage'

function extractVisibleText(html) {
  let text = html.replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
  text = text.replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
  text = text.replace(/<[^>]+>/g, ' ')
  return text.replace(/\s+/g, ' ').trim()
}

describe('Live tracking snapping, boarding stop consistency & LivePage text integrity', () => {
  const roadPath = [
    [15.3575, 75.1383], // Stop 1: Chennamma Circle
    [15.3630, 75.1330],
    [15.3695, 75.1265], // Stop 2: Vidyanagar
    [15.3755, 75.1220],
    [15.3810, 75.1180], // Stop 3: Unkal
    [15.3617, 75.0849], // Stop 4: Airport
  ]

  const orderedStops = [
    { id: 'rs1', route_id: 'r12', stop_id: 's1', seq: 0, stop: { id: 's1', name_en: 'Chennamma Circle', name_kn: 'ಚೆನ್ನಮ್ಮ ವೃತ್ತ', lat: 15.3578, lng: 75.1386 } },
    { id: 'rs2', route_id: 'r12', stop_id: 's2', seq: 1, stop: { id: 's2', name_en: 'Vidyanagar', name_kn: 'ವಿದ್ಯಾನಗರ', lat: 15.3698, lng: 75.1269 } },
    { id: 'rs3', route_id: 'r12', stop_id: 's3', seq: 2, stop: { id: 's3', name_en: 'Unkal', name_kn: 'ಉಣಕಲ್', lat: 15.3813, lng: 75.1184 } },
    { id: 'rs4', route_id: 'r12', stop_id: 's4', seq: 3, stop: { id: 's4', name_en: 'Airport', name_kn: 'ವಿಮಾನ ನಿಲ್ದಾಣ', lat: 15.3620, lng: 75.0852 } },
  ]

  it('snaps stops onto the road line without mutating original stop coordinates', () => {
    const snapped = snapStopsToPath(orderedStops, roadPath)
    expect(snapped).toHaveLength(4)

    expect(snapped[0].snappedLat).toBeCloseTo(15.3575, 3)
    expect(snapped[0].snappedLng).toBeCloseTo(75.1383, 3)
    // Original DB coordinates untouched
    expect(orderedStops[0].stop.lat).toBe(15.3578)
    expect(orderedStops[0].stop.lng).toBe(75.1386)
  })

  it('snaps live bus to path when <= 60m away and leaves raw coords when > 60m away', () => {
    // 25m perpendicular offset near midpoint
    const closeBus = { lat: 15.3632, lng: 75.1331 }
    const snappedClose = snapBusToPath(closeBus, roadPath, 60, 0)
    expect(snappedClose.isSnapped).toBe(true)
    expect(snappedClose.snapDistMeters).toBeLessThanOrEqual(60)
    expect(snappedClose.coveredPath.length).toBeGreaterThanOrEqual(2)
    expect(snappedClose.remainingPath.length).toBeGreaterThanOrEqual(2)

    // Mock GPS ~350m away from road
    const farMockBus = { lat: 15.3665, lng: 75.1365 }
    const snappedFar = snapBusToPath(farMockBus, roadPath, 60, 0)
    expect(snappedFar.isSnapped).toBe(false)
    expect(snappedFar.snapDistMeters).toBeGreaterThan(60)
    expect(snappedFar.displayLat).toBe(farMockBus.lat)
    expect(snappedFar.displayLng).toBe(farMockBus.lng)
    // Still provides aligned split along road path for covered/remaining
    expect(snappedFar.coveredPath.length).toBeGreaterThanOrEqual(2)
    expect(snappedFar.remainingPath.length).toBeGreaterThanOrEqual(2)
  })

  it('splits polyline cleanly in both forward and reverse directions and samples direction arrows', () => {
    const forward = splitPolylineAtPoint(roadPath, { lat: 15.3695, lng: 75.1265 }, 0)
    expect(forward.coveredPath[0]).toEqual([15.3575, 75.1383])
    expect(forward.remainingPath[forward.remainingPath.length - 1]).toEqual([15.3617, 75.0849])

    const reverse = splitPolylineAtPoint(roadPath, { lat: 15.3695, lng: 75.1265 }, 1)
    expect(reverse.coveredPath[0]).toEqual([15.3617, 75.0849])
    expect(reverse.remainingPath[reverse.remainingPath.length - 1]).toEqual([15.3575, 75.1383])

    const arrows = sampleRouteArrows(roadPath, 4)
    expect(arrows.length).toBeGreaterThan(0)
    for (const a of arrows) {
      expect(Number.isFinite(a.lat)).toBe(true)
      expect(Number.isFinite(a.lng)).toBe(true)
      expect(a.bearing).toBeGreaterThanOrEqual(0)
      expect(a.bearing).toBeLessThan(360)
    }
  })

  it('picks ONE consistent upcoming boarding stop and flags when bus has already passed the stop', () => {
    // Bus at Vidyanagar (stop 2, past Chennamma Circle), moving toward Unkal -> Airport
    const busAtVidyanagar = { lat: 15.3695, lng: 75.1265, speed_kmh: 0 }
    // User stands near Chennamma Circle (stop 1, already passed by the bus!), WITHOUT a journey search
    const userNearPassedStop = { lat: 15.3576, lng: 75.1384 }

    const resolvedAuto = resolveBoardingStop({
      boardingStopId: null,
      tripRouteStops: orderedStops,
      direction: 0,
      busPosition: busAtVidyanagar,
      userPosition: userNearPassedStop,
      routeGeometry: roadPath,
    })

    // Nearest upcoming stop AHEAD of bus is Vidyanagar/Unkal (not already-passed Chennamma Circle)
    expect(resolvedAuto.boardingStop?.id).not.toBe('s1')
    expect(resolvedAuto.boardingStopEta?.hasPassed).toBe(false)

    // With explicit searched boardingStopId = s1, detects that the bus already passed s1
    const resolvedPassed = resolveBoardingStop({
      boardingStopId: 's1',
      tripRouteStops: orderedStops,
      direction: 0,
      busPosition: busAtVidyanagar,
      userPosition: userNearPassedStop,
      routeGeometry: roadPath,
    })
    expect(resolvedPassed.boardingStop?.id).toBe('s1')
    expect(resolvedPassed.boardingStopEta?.hasPassed).toBe(true)
    expect(resolvedPassed.boardingStopEta?.etaMinutes).toBeNull()
  })

  it('computes realistic non-NaN numbers for a mock location 5+ km away', () => {
    const farUserPos = { lat: 15.4200, lng: 75.1800 } // > 7 km away from Hubballi stops
    const walk = computeWalkTime(farUserPos, orderedStops[0].stop, {
      approximateMultiplier: 1.3,
      isApproximate: true,
    })

    expect(Number.isFinite(walk.distanceMeters)).toBe(true)
    expect(walk.distanceMeters).toBeGreaterThan(5000)
    expect(Number.isFinite(walk.walkMinutes)).toBe(true)
    expect(walk.walkMinutes).toBeGreaterThan(60)
  })

  describe('LivePage rendered text & interpolation checks', () => {
    beforeEach(async () => {
      await i18n.changeLanguage('en')
      const routeObj = {
        id: 'r12',
        code: '12',
        name_en: 'Chennamma Circle - Airport via Unkal',
        name_kn: 'ಚೆನ್ನಮ್ಮ ವೃತ್ತ - ವಿಮಾನ ನಿಲ್ದಾಣ',
        color: '#12A676',
        geometry: {
          type: 'LineString',
          coordinates: roadPath.map(([lat, lng]) => [lng, lat]),
        },
      }
      const stops = orderedStops.map((o) => o.stop)

      mockStoreRefs.data = {
        routes: [routeObj],
        stops,
        routeStops: orderedStops,
        schedules: [{ route_id: 'r12', day_type: 'weekday', headway_min: 15 }],
      }

      mockStoreRefs.location = {
        position: { lat: 15.3680, lng: 75.1280 },
        accuracy: 15,
        status: 'granted',
        start: () => {},
      }

      mockStoreRefs.live = {
        selectedTripId: 'trip-12',
        speedsByTrip: {},
        positionsByTrip: {},
        setSelectedTripId: () => {},
        isReconnecting: false,
        reportCrowd: async () => ({ success: true }),
        trips: [
          {
            id: 'trip-12',
            route_id: 'r12',
            direction: 0,
            status: 'delayed',
            delay_reason: 'Road work',
            delay_minutes: 10,
            crowd_level: 'moderate',
            effective_crowd: 'moderate',
            bus: { id: 'b1', reg_no: 'KA25F0012' },
            route: routeObj,
            position: {
              lat: 15.3630,
              lng: 75.1330,
              speed_kmh: 0,
              updated_at: new Date().toISOString(),
            },
          },
        ],
      }
    })

    it('renders "Delay advisory: Road work (about 10 min)" and has zero "{{" placeholders in English and Kannada', async () => {
      const enHtml = renderToString(
        <MemoryRouter initialEntries={['/live?trip=trip-12']}>
          <LivePage />
        </MemoryRouter>
      )
      const enText = extractVisibleText(enHtml)

      expect(enText).toContain('Delay advisory: Road work (about 10 min)')
      expect(enText).not.toContain('{{')
      expect(enText).not.toContain('}}')
      expect(enText).not.toContain('NaN')
      expect(enText).not.toContain('0 km/h')
      expect(enText).not.toContain('To Bus')
      expect(enText).toContain('To stop')
      expect(enText).toContain('Your stop')
      expect(enText).toContain('Next stop of the bus')

      await i18n.changeLanguage('kn')
      const knHtml = renderToString(
        <MemoryRouter initialEntries={['/live?trip=trip-12']}>
          <LivePage />
        </MemoryRouter>
      )
      const knText = extractVisibleText(knHtml)
      expect(knText).not.toContain('{{')
      expect(knText).not.toContain('}}')
      expect(knText).not.toContain('NaN')
    })
  })
})
