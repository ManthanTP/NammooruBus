/**
 * Pure report builder for driver trip logs, admin trip reports, and CSV/print exports.
 */

import { crowdSeverity, normalizeCrowdLevel } from './crowd'

function csvEscape(val) {
  const str = val === null || val === undefined ? '' : String(val)
  const escaped = str.replace(/"/g, '""')
  if (/[",\n\r]/.test(escaped)) {
    return `"${escaped}"`
  }
  return escaped
}

export function formatTripDuration(startedAt, endedAt, now = Date.now()) {
  if (!startedAt) return { minutes: 0, label: '--' }
  const startMs = new Date(startedAt).getTime()
  const endMs = endedAt ? new Date(endedAt).getTime() : now
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    return { minutes: 0, label: '--' }
  }
  const minutes = Math.max(1, Math.round((endMs - startMs) / 60000))
  if (minutes >= 60) {
    const h = Math.floor(minutes / 60)
    const m = minutes % 60
    return { minutes, label: `${h}h ${m}m` }
  }
  return { minutes, label: `${minutes} min` }
}

/**
 * Builds a complete, normalized report object for a single trip.
 *
 * @param {Object} trip
 * @param {Array<Object>} [events] - rows from trip_events for this trip
 * @param {Array<Object>} [crowdReports] - rows from crowd_reports for this trip
 * @param {number} [fallbackDistanceKm] - optional route distance fallback if trip.distance_km is missing
 */
export function buildTripReport(trip, events = [], crowdReports = [], fallbackDistanceKm = 0) {
  if (!trip) return null

  const tripEvents = [...(events || [])].sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  )
  const reports = [...(crowdReports || [])].sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  )

  const delayEvents = tripEvents
    .filter((e) => e.event_type === 'delayed')
    .map((e) => ({
      id: e.id,
      created_at: e.created_at,
      reason: e.reason || 'Unspecified delay',
      delay_minutes: e.delay_minutes != null ? Number(e.delay_minutes) : null,
    }))

  // Fallback if trip status was set to delayed before trip_events existed
  if (delayEvents.length === 0 && (trip.status === 'delayed' || trip.delay_reason || trip.delay_minutes)) {
    delayEvents.push({
      id: `${trip.id}-delay`,
      created_at: trip.started_at,
      reason: trip.delay_reason || 'Marked delayed',
      delay_minutes: trip.delay_minutes != null ? Number(trip.delay_minutes) : null,
    })
  }

  const breakdownEvents = tripEvents
    .filter((e) => e.event_type === 'breakdown')
    .map((e) => ({
      id: e.id,
      created_at: e.created_at,
      note: e.note || 'Breakdown reported',
    }))

  if (breakdownEvents.length === 0 && (trip.status === 'breakdown' || trip.breakdown_note)) {
    breakdownEvents.push({
      id: `${trip.id}-breakdown`,
      created_at: trip.started_at,
      note: trip.breakdown_note || 'Breakdown reported',
    })
  }

  const resumedEvents = tripEvents
    .filter((e) => e.event_type === 'resumed')
    .map((e) => ({
      id: e.id,
      created_at: e.created_at,
      note: e.note || 'Service resumed',
    }))

  const diversionEvents = tripEvents
    .filter((e) => e.event_type === 'diversion')
    .map((e) => ({
      id: e.id,
      created_at: e.created_at,
      note: e.note || 'Route diversion',
    }))

  if (diversionEvents.length === 0 && (trip.status === 'diversion' || trip.diversion_note)) {
    diversionEvents.push({
      id: `${trip.id}-diversion`,
      created_at: trip.started_at,
      note: trip.diversion_note || 'Route diversion',
    })
  }

  const offRouteEvents = tripEvents
    .filter((e) => e.event_type === 'off_route')
    .map((e) => ({
      id: e.id,
      started_at: e.created_at,
      ended_at: e.ended_at || null,
      max_distance_m: e.max_distance_m != null ? Number(e.max_distance_m) : null,
      detour_calculated: Boolean(e.detour_calculated),
      detour_distance_m: e.detour_distance_m != null ? Number(e.detour_distance_m) : null,
      osrm_failures: e.osrm_failures != null ? Number(e.osrm_failures) : 0,
      note: e.note || 'Deviated from saved route',
    }))

  const crowdTimeline = []
  tripEvents
    .filter((e) => e.event_type === 'crowd' && normalizeCrowdLevel(e.crowd_level))
    .forEach((e) => {
      crowdTimeline.push({
        timestamp: e.created_at,
        level: normalizeCrowdLevel(e.crowd_level),
        source: 'driver',
      })
    })

  reports.forEach((r) => {
    const lvl = normalizeCrowdLevel(r.level)
    if (lvl) {
      crowdTimeline.push({
        timestamp: r.created_at,
        level: lvl,
        source: 'passenger',
      })
    }
  })

  crowdTimeline.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime())

  // Peak crowd across timeline, trip.peak_crowd, and trip.crowd_level
  let peakCrowd = normalizeCrowdLevel(trip.peak_crowd) || normalizeCrowdLevel(trip.crowd_level) || 'unknown'
  for (const item of crowdTimeline) {
    if (crowdSeverity(item.level) > crowdSeverity(peakCrowd)) {
      peakCrowd = item.level
    }
  }

  const dur = formatTripDuration(trip.started_at, trip.ended_at)
  const rawDist = Number(trip.distance_km)
  const distanceKm = Number.isFinite(rawDist) && rawDist > 0
    ? Math.round(rawDist * 100) / 100
    : (Number.isFinite(Number(fallbackDistanceKm)) && Number(fallbackDistanceKm) > 0
        ? Math.round(Number(fallbackDistanceKm) * 100) / 100
        : 0)

  return {
    ...trip,
    durationMinutes: dur.minutes,
    durationLabel: dur.label,
    distanceKm,
    delayEvents,
    delayCount: delayEvents.length,
    totalDelayMinutes: delayEvents.reduce((sum, d) => sum + (Number.isFinite(d.delay_minutes) ? d.delay_minutes : 0), 0),
    breakdownEvents,
    breakdownCount: breakdownEvents.length,
    resumedEvents,
    diversionEvents,
    diversionCount: diversionEvents.length,
    offRouteEvents,
    offRouteCount: offRouteEvents.length,
    maxOffRouteMeters: offRouteEvents.reduce(
      (max, ev) => (Number.isFinite(ev.max_distance_m) && ev.max_distance_m > max ? ev.max_distance_m : max),
      0
    ),
    detourCalculatedCount: offRouteEvents.filter((ev) => ev.detour_calculated).length,
    totalDetourMeters: offRouteEvents.reduce(
      (sum, ev) => sum + (Number.isFinite(ev.detour_distance_m) && ev.detour_distance_m > 0 ? ev.detour_distance_m : 0),
      0
    ),
    totalOsrmFailures: offRouteEvents.reduce(
      (sum, ev) => sum + (Number.isFinite(ev.osrm_failures) && ev.osrm_failures > 0 ? ev.osrm_failures : 0),
      0
    ),
    crowdTimeline,
    peakCrowd,
    passengerCrowdReportCount: reports.length,
  }
}

export function buildTripReportsSummary(reports = []) {
  let totalMinutes = 0
  let totalDistanceKm = 0
  let delayedTripsCount = 0
  let breakdownTripsCount = 0
  let offRouteTripsCount = 0
  let totalPassengerCrowdReports = 0

  for (const r of reports) {
    totalMinutes += r.durationMinutes || 0
    totalDistanceKm += r.distanceKm || 0
    if (r.delayCount > 0 || r.status === 'delayed') delayedTripsCount++
    if (r.breakdownCount > 0 || r.status === 'breakdown') breakdownTripsCount++
    if (r.offRouteCount > 0 || r.is_off_route) offRouteTripsCount++
    totalPassengerCrowdReports += r.passengerCrowdReportCount || 0
  }

  return {
    totalTrips: reports.length,
    totalMinutes,
    totalHours: (totalMinutes / 60).toFixed(1),
    totalDistanceKm: Math.round(totalDistanceKm * 10) / 10,
    delayedCount: delayedTripsCount,
    breakdownCount: breakdownTripsCount,
    offRouteCount: offRouteTripsCount,
    totalPassengerCrowdReports,
  }
}

function formatEventDetails(events = [], type) {
  return events
    .map((e) => {
      const ts = (e.created_at || e.started_at) ? new Date(e.created_at || e.started_at).toISOString() : ''
      if (type === 'delay') {
        const mins = e.delay_minutes != null ? `${e.delay_minutes}m ` : ''
        return `${ts} (${mins}${e.reason})`
      }
      if (type === 'breakdown' || type === 'diversion') {
        return `${ts} (${e.note})`
      }
      if (type === 'off_route') {
        const end = e.ended_at ? new Date(e.ended_at).toISOString() : 'ongoing'
        const maxM = e.max_distance_m != null ? `, max ${e.max_distance_m}m` : ''
        const detourInfo = e.detour_calculated
          ? `, detour ${e.detour_distance_m != null ? `${e.detour_distance_m}m` : 'yes'}`
          : ', detour no'
        const osrmInfo = e.osrm_failures > 0 ? `, osrm_fail ${e.osrm_failures}` : ''
        return `${ts} -> ${end}${maxM}${detourInfo}${osrmInfo}`
      }
      return `${e.timestamp || ''} [${e.source}] ${e.level}`
    })
    .join(' | ')
}

export function buildDriverTripsCsv(reports = []) {
  const headers = [
    'Trip ID',
    'Route Code',
    'Route Name',
    'Direction',
    'Bus Number',
    'Status',
    'Started At',
    'Ended At',
    'Duration (min)',
    'Distance (km)',
    'Delay Events',
    'Delay Details',
    'Breakdown Events',
    'Breakdown Details',
    'Diversion Events',
    'Diversion Details',
    'Off-Route Events',
    'Detour Distance (m)',
    'OSRM Failures',
    'Off-Route Details',
    'Peak Crowd',
    'Passenger Crowd Reports',
    'Crowd Timeline',
  ]

  const rows = reports.map((r) => [
    r.id,
    r.route?.code || r.routes?.code || '',
    r.route?.name_en || r.routes?.name_en || '',
    r.direction === 1 ? 'Return (1)' : 'Forward (0)',
    r.bus?.reg_no || r.buses?.reg_no || '',
    r.status || '',
    r.started_at || '',
    r.ended_at || '',
    r.durationMinutes ?? 0,
    r.distanceKm ?? 0,
    r.delayCount ?? 0,
    formatEventDetails(r.delayEvents, 'delay'),
    r.breakdownCount ?? 0,
    formatEventDetails(r.breakdownEvents, 'breakdown'),
    r.diversionCount ?? 0,
    formatEventDetails(r.diversionEvents, 'diversion'),
    r.offRouteCount ?? 0,
    r.totalDetourMeters ?? 0,
    r.totalOsrmFailures ?? 0,
    formatEventDetails(r.offRouteEvents, 'off_route'),
    r.peakCrowd || 'unknown',
    r.passengerCrowdReportCount ?? 0,
    formatEventDetails(r.crowdTimeline, 'crowd'),
  ])

  return [headers, ...rows].map((row) => row.map(csvEscape).join(',')).join('\n')
}

export function buildAdminTripsCsv(reports = []) {
  const headers = [
    'Trip ID',
    'Route Code',
    'Route Name',
    'Bus Number',
    'Driver Name',
    'Status',
    'Started At',
    'Ended At',
    'Duration (min)',
    'Distance (km)',
    'Delays',
    'Delay Details',
    'Breakdowns',
    'Breakdown Details',
    'Diversions',
    'Off-Route Events',
    'Detour Distance (m)',
    'OSRM Failures',
    'Off-Route Details',
    'Peak Crowd',
    'Passenger Crowd Reports',
  ]

  const rows = reports.map((r) => [
    r.id,
    r.route?.code || r.routes?.code || '',
    r.route?.name_en || r.routes?.name_en || '',
    r.bus?.reg_no || r.buses?.reg_no || '',
    r.drivers?.profiles?.full_name || r.driverName || '',
    r.status || '',
    r.started_at || '',
    r.ended_at || '',
    r.durationMinutes ?? 0,
    r.distanceKm ?? 0,
    r.delayCount ?? 0,
    formatEventDetails(r.delayEvents, 'delay'),
    r.breakdownCount ?? 0,
    formatEventDetails(r.breakdownEvents, 'breakdown'),
    r.diversionCount ?? 0,
    r.offRouteCount ?? 0,
    r.totalDetourMeters ?? 0,
    r.totalOsrmFailures ?? 0,
    formatEventDetails(r.offRouteEvents, 'off_route'),
    r.peakCrowd || 'unknown',
    r.passengerCrowdReportCount ?? 0,
  ])

  return [headers, ...rows].map((row) => row.map(csvEscape).join(',')).join('\n')
}
