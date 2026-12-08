import { describe, it, expect } from 'vitest'
import { resolveCrowdLevel, normalizeCrowdLevel } from '../crowd'
import { buildTripReport, buildTripReportsSummary, buildDriverTripsCsv, buildAdminTripsCsv } from '../tripReport'

describe('Task 2: Unified crowd rule & trip report builder', () => {
  const now = new Date('2026-12-08T12:00:00Z').getTime()

  it('uses latest driver crowd level when newer than 10 minutes', () => {
    const res = resolveCrowdLevel({
      driverCrowdLevel: 'full',
      driverCrowdUpdatedAt: new Date(now - 5 * 60 * 1000).toISOString(),
      passengerReports: [
        { level: 'empty', created_at: new Date(now - 2 * 60 * 1000).toISOString() },
        { level: 'empty', created_at: new Date(now - 1 * 60 * 1000).toISOString() },
      ],
      now,
    })

    expect(res.level).toBe('full')
    expect(res.source).toBe('driver')
  })

  it('falls back to majority of recent passenger reports when driver update is older than 10 min', () => {
    const res = resolveCrowdLevel({
      driverCrowdLevel: 'full',
      driverCrowdUpdatedAt: new Date(now - 15 * 60 * 1000).toISOString(),
      passengerReports: [
        { level: 'empty', created_at: new Date(now - 3 * 60 * 1000).toISOString() },
        { level: 'moderate', created_at: new Date(now - 2 * 60 * 1000).toISOString() },
        { level: 'moderate', created_at: new Date(now - 1 * 60 * 1000).toISOString() },
      ],
      now,
    })

    expect(res.level).toBe('moderate')
    expect(res.source).toBe('passengers')
    expect(res.recentReportCount).toBe(3)
  })

  it('expires old reports (> 10 min) and returns unknown', () => {
    const res = resolveCrowdLevel({
      driverCrowdLevel: 'moderate',
      driverCrowdUpdatedAt: new Date(now - 12 * 60 * 1000).toISOString(),
      passengerReports: [
        { level: 'full', created_at: new Date(now - 11 * 60 * 1000).toISOString() },
      ],
      now,
    })

    expect(res.level).toBe('unknown')
    expect(res.source).toBe('expired')
    expect(res.recentReportCount).toBe(0)
  })

  it('normalizes numeric and string crowd levels cleanly', () => {
    expect(normalizeCrowdLevel(1)).toBe('empty')
    expect(normalizeCrowdLevel(2)).toBe('moderate')
    expect(normalizeCrowdLevel(3)).toBe('full')
    expect(normalizeCrowdLevel('full')).toBe('full')
    expect(normalizeCrowdLevel('invalid')).toBeNull()
  })

  it('builds complete trip report with delays, breakdowns, crowd timeline, peak and CSV', () => {
    const trip = {
      id: 'trip-1',
      status: 'ended',
      direction: 0,
      started_at: '2026-12-08T10:00:00Z',
      ended_at: '2026-12-08T10:45:00Z',
      distance_km: 12.4,
      crowd_level: 'empty',
      route: { code: '201', name_en: 'OBS - Airport' },
      bus: { reg_no: 'KA25F1001' },
    }
    const events = [
      { id: 'e1', event_type: 'crowd', crowd_level: 'empty', created_at: '2026-12-08T10:05:00Z' },
      { id: 'e2', event_type: 'delayed', reason: 'Traffic jam', delay_minutes: 8, created_at: '2026-12-08T10:15:00Z' },
      { id: 'e3', event_type: 'breakdown', note: 'Tyre puncture', created_at: '2026-12-08T10:25:00Z' },
      { id: 'e4', event_type: 'resumed', note: 'Repaired', created_at: '2026-12-08T10:35:00Z' },
    ]
    const crowdReports = [
      { id: 'cr1', level: 'moderate', created_at: '2026-12-08T10:12:00Z' },
      { id: 'cr2', level: 'full', created_at: '2026-12-08T10:20:00Z' },
    ]

    const report = buildTripReport(trip, events, crowdReports)
    expect(report.durationMinutes).toBe(45)
    expect(report.distanceKm).toBe(12.4)
    expect(report.delayCount).toBe(1)
    expect(report.delayEvents[0].reason).toBe('Traffic jam')
    expect(report.delayEvents[0].delay_minutes).toBe(8)
    expect(report.breakdownCount).toBe(1)
    expect(report.breakdownEvents[0].note).toBe('Tyre puncture')
    expect(report.resumedEvents).toHaveLength(1)
    expect(report.crowdTimeline).toHaveLength(3)
    expect(report.peakCrowd).toBe('full')
    expect(report.passengerCrowdReportCount).toBe(2)

    const summary = buildTripReportsSummary([report])
    expect(summary.delayedCount).toBe(1)
    expect(summary.breakdownCount).toBe(1)
    expect(summary.totalDistanceKm).toBe(12.4)

    const driverCsv = buildDriverTripsCsv([report])
    expect(driverCsv).toContain('Traffic jam')
    expect(driverCsv).toContain('Tyre puncture')
    expect(driverCsv).toContain('full')

    const adminCsv = buildAdminTripsCsv([report])
    expect(adminCsv).toContain('Delays')
    expect(adminCsv).toContain('Breakdowns')
    expect(adminCsv).toContain('Peak Crowd')
  })
})
