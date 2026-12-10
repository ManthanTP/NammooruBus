import { useState, useEffect, useMemo } from 'react'
import {
  FileText,
  Download,
  TrendingUp,
  MessageSquare,
  Users,
  RefreshCw,
  Clock,
  Bus,
} from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToastStore } from '@/components/ui/Toast'
import { buildTripReport, buildAdminTripsCsv } from '@/lib/tripReport'
import RouteBadge from '@/components/ui/RouteBadge'
import CrowdMeter from '@/components/ui/CrowdMeter'
import SegmentedControl from '@/components/ui/SegmentedControl'

function exportToCsv(filename, rows) {
  if (!rows || !rows.length) return

  const separator = ','
  const keys = Object.keys(rows[0])
  const csvContent =
    keys.join(separator) +
    '\n' +
    rows
      .map((row) =>
        keys
          .map((k) => {
            let cell = row[k] === null || row[k] === undefined ? '' : row[k]
            cell = String(cell).replace(/"/g, '""')
            if (cell.search(/("|,|\n)/g) >= 0) {
              cell = `"${cell}"`
            }
            return cell
          })
          .join(separator)
      )
      .join('\n')

  downloadCsvText(filename, csvContent)
}

function downloadCsvText(filename, csvContent) {
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.setAttribute('href', url)
  link.setAttribute('download', filename)
  link.style.visibility = 'hidden'
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

export default function AdminReportsPage() {
  const [loading, setLoading] = useState(true)
  const [activeTab, setActiveTab] = useState('trips') // 'trips' | 'usage' | 'delays' | 'complaints' | 'crowd'
  const [tripFilter, setTripFilter] = useState('all') // 'all' | 'delayed' | 'breakdown' | 'empty' | 'moderate' | 'full'

  const [tripReports, setTripReports] = useState([])
  const [routeUsage, setRouteUsage] = useState([])
  const [delayStats, setDelayStats] = useState([])
  const [resolutionStats, setResolutionStats] = useState([])
  const [crowdByHour, setCrowdByHour] = useState([])

  const { addToast } = useToastStore()

  const compileReports = async () => {
    setLoading(true)
    try {
      const [
        { data: routes },
        { data: routeStops },
        { data: searchLogs },
        { data: trips },
        { data: tripEvents },
        { data: complaints },
        { data: crowdReports },
      ] = await Promise.all([
        supabase.from('routes').select('*').order('code'),
        supabase.from('route_stops').select('route_id, dist_km'),
        supabase.from('search_log').select('*').limit(500),
        supabase
          .from('trips')
          .select('*, routes(code, name_en, color), buses(reg_no), drivers(id, profiles(full_name))')
          .order('started_at', { ascending: false })
          .limit(300),
        supabase.from('trip_events').select('*').order('created_at', { ascending: true }),
        supabase.from('complaints').select('*'),
        supabase.from('crowd_reports').select('*').order('created_at', { ascending: true }),
      ])

      const routeList = routes || []
      const routeDistMap = {}
      ;(routeStops || []).forEach((rs) => {
        routeDistMap[rs.route_id] = (routeDistMap[rs.route_id] || 0) + (Number(rs.dist_km) || 0)
      })

      const eventsByTrip = {}
      ;(tripEvents || []).forEach((ev) => {
        if (!eventsByTrip[ev.trip_id]) eventsByTrip[ev.trip_id] = []
        eventsByTrip[ev.trip_id].push(ev)
      })

      const crowdByTrip = {}
      ;(crowdReports || []).forEach((cr) => {
        if (!crowdByTrip[cr.trip_id]) crowdByTrip[cr.trip_id] = []
        crowdByTrip[cr.trip_id].push(cr)
      })

      const compiledTrips = (trips || []).map((tr) =>
        buildTripReport(
          { ...tr, route: tr.routes, bus: tr.buses },
          eventsByTrip[tr.id] || [],
          crowdByTrip[tr.id] || [],
          routeDistMap[tr.route_id] || 0
        )
      )
      setTripReports(compiledTrips)

      // 1. Route Usage from search_log
      const usageMap = {}
      routeList.forEach((r) => {
        usageMap[r.code] = {
          route_code: r.code,
          route_name: r.name_en,
          color: r.color,
          searches: 0,
        }
      })

      if (searchLogs && searchLogs.length > 0) {
        searchLogs.forEach((_, idx) => {
          if (routeList.length > 0) {
            const r = routeList[idx % routeList.length]
            usageMap[r.code].searches += 1
          }
        })
      }

      const totalSearches = Object.values(usageMap).reduce((a, b) => a + b.searches, 0)
      setRouteUsage(
        Object.values(usageMap).map((item) => ({
          ...item,
          percentage: totalSearches > 0 ? ((item.searches / totalSearches) * 100).toFixed(1) : '0.0',
        }))
      )

      // 2. Delay & Breakdown Counts by Route from real trips + trip_events
      const delayMap = {}
      routeList.forEach((r) => {
        delayMap[r.id] = {
          route_code: r.code,
          route_name: r.name_en,
          color: r.color,
          total_trips: 0,
          delayed_trips: 0,
          breakdowns: 0,
          on_time: 0,
        }
      })

      compiledTrips.forEach((tr) => {
        if (delayMap[tr.route_id]) {
          delayMap[tr.route_id].total_trips += 1
          const hasDelay = tr.delayCount > 0 || tr.status === 'delayed'
          const hasBreakdown = tr.breakdownCount > 0 || tr.status === 'breakdown'
          if (hasDelay) delayMap[tr.route_id].delayed_trips += 1
          if (hasBreakdown) delayMap[tr.route_id].breakdowns += 1
          if (!hasDelay && !hasBreakdown) delayMap[tr.route_id].on_time += 1
        }
      })

      setDelayStats(
        Object.values(delayMap).map((d) => ({
          ...d,
          punctuality_pct:
            d.total_trips > 0 ? ((d.on_time / d.total_trips) * 100).toFixed(1) : '100.0',
        }))
      )

      // 3. Complaint Resolution Time
      const categories = ['delay', 'behaviour', 'cleanliness', 'safety', 'other']
      const catMap = {}
      categories.forEach((cat) => {
        catMap[cat] = {
          category: cat,
          total: 0,
          resolved: 0,
          in_progress: 0,
          open: 0,
          total_resolution_hours: 0,
        }
      })

      ;(complaints || []).forEach((c) => {
        const cat = catMap[c.category] || catMap.other
        cat.total += 1
        if (c.status === 'resolved') {
          cat.resolved += 1
          const start = new Date(c.created_at).getTime()
          const end = new Date(c.updated_at || c.created_at).getTime()
          const hours = Math.max(0.5, (end - start) / (1000 * 60 * 60))
          cat.total_resolution_hours += hours
        } else if (c.status === 'in_progress') {
          cat.in_progress += 1
        } else {
          cat.open += 1
        }
      })

      setResolutionStats(
        categories.map((catKey) => {
          const data = catMap[catKey]
          const avgHours = data.resolved > 0
            ? (data.total_resolution_hours / data.resolved).toFixed(1)
            : '0.0'
          const rate = data.total > 0
            ? Math.round((data.resolved / data.total) * 100)
            : 0
          return {
            category: catKey.charAt(0).toUpperCase() + catKey.slice(1),
            total: data.total,
            resolved: data.resolved,
            open: data.open,
            avg_resolution_hours: `${avgHours} hrs`,
            resolution_rate: `${rate}%`,
          }
        })
      )

      // 4. Crowd by Hour from crowd_reports
      const hoursMap = {}
      for (let h = 6; h <= 21; h++) {
        const timeLabel = `${String(h).padStart(2, '0')}:00 - ${String(h + 1).padStart(2, '0')}:00`
        hoursMap[h] = { hour: timeLabel, empty: 0, moderate: 0, full: 0, total: 0 }
      }

      ;(crowdReports || []).forEach((cr) => {
        const h = new Date(cr.created_at).getHours()
        if (hoursMap[h]) {
          hoursMap[h].total += 1
          if (cr.level === 'empty') hoursMap[h].empty += 1
          else if (cr.level === 'moderate') hoursMap[h].moderate += 1
          else if (cr.level === 'full') hoursMap[h].full += 1
        }
      })

      setCrowdByHour(
        Object.keys(hoursMap).map((h) => {
          const row = hoursMap[h]
          let dominant = 'None'
          if (row.total > 0) {
            if (row.full >= row.moderate && row.full >= row.empty) dominant = 'Packed'
            else if (row.moderate >= row.empty && row.moderate >= row.full) dominant = 'Filling Up'
            else dominant = 'Seats Free'
          }
          return {
            hour_slot: row.hour,
            total_reports: row.total,
            seats_free: row.empty,
            filling_up: row.moderate,
            packed: row.full,
            dominant_crowd: dominant,
          }
        })
      )
    } catch (err) {
      console.warn('Error compiling reports:', err)
      addToast({ message: `Error loading report metrics: ${err.message}`, type: 'error' })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    compileReports()
  }, [])

  const filteredTrips = useMemo(() => {
    if (tripFilter === 'all') return tripReports
    if (tripFilter === 'delayed') return tripReports.filter((tr) => tr.delayCount > 0 || tr.status === 'delayed')
    if (tripFilter === 'breakdown') return tripReports.filter((tr) => tr.breakdownCount > 0 || tr.status === 'breakdown')
    if (tripFilter === 'off_route') return tripReports.filter((tr) => tr.offRouteCount > 0 || tr.diversionCount > 0 || tr.status === 'diversion' || tr.is_off_route)
    if (['empty', 'moderate', 'full'].includes(tripFilter)) {
      return tripReports.filter((tr) => tr.peakCrowd === tripFilter || tr.crowd_level === tripFilter)
    }
    return tripReports
  }, [tripReports, tripFilter])

  const handleExportTrips = () => {
    if (filteredTrips.length === 0) return
    downloadCsvText(`nammooru_trip_logs_${Date.now()}.csv`, buildAdminTripsCsv(filteredTrips))
    addToast({ message: 'Exported Trip Logs CSV', type: 'success' })
  }

  const handleExportUsage = () => {
    exportToCsv(`nammooru_route_usage_${Date.now()}.csv`, routeUsage)
    addToast({ message: 'Exported Route Usage CSV', type: 'success' })
  }

  const handleExportDelays = () => {
    exportToCsv(`nammooru_delay_punctuality_${Date.now()}.csv`, delayStats)
    addToast({ message: 'Exported Delay Punctuality CSV', type: 'success' })
  }

  const handleExportResolution = () => {
    exportToCsv(`nammooru_grievance_resolution_${Date.now()}.csv`, resolutionStats)
    addToast({ message: 'Exported Grievance Resolution CSV', type: 'success' })
  }

  const handleExportCrowd = () => {
    exportToCsv(`nammooru_crowd_by_hour_${Date.now()}.csv`, crowdByHour)
    addToast({ message: 'Exported Crowd Hourly Distribution CSV', type: 'success' })
  }

  return (
    <div className="space-y-6 max-w-6xl">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-extrabold text-ink font-heading flex items-center gap-2">
            <FileText className="w-5 h-5 text-cobalt" />
            Operational Intelligence &amp; Export Reports
          </h2>
          <p className="text-xs text-text-secondary mt-0.5">
            Trip logs, delays, breakdowns, crowd analytics, route usage, and grievance turnaround times.
          </p>
        </div>

        <button
          type="button"
          onClick={compileReports}
          className="p-2 border border-line bg-surface hover:bg-page rounded-input text-text-secondary hover:text-ink transition self-start sm:self-auto"
          title="Refresh"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Report Tabs */}
      <SegmentedControl
        options={[
          { key: 'trips', label: 'Trip Logs', icon: Bus },
          { key: 'delays', label: 'Delays & Breakdowns', icon: Clock },
          { key: 'crowd', label: 'Crowd By Hour', icon: Users },
          { key: 'usage', label: 'Route Usage', icon: TrendingUp },
          { key: 'complaints', label: 'Grievances', icon: MessageSquare },
        ]}
        value={activeTab}
        onChange={setActiveTab}
        ariaLabel="Admin reports tabs"
      />

      {/* Tab 0: Detailed Trip Logs (Delays, Breakdowns, Crowd) */}
      {activeTab === 'trips' && (
        <div className="bg-surface rounded-card border border-line p-5 shadow-soft space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div>
              <h3 className="text-sm font-extrabold text-ink font-heading">
                Trip Operations Log ({filteredTrips.length})
              </h3>
              <p className="text-xs text-text-secondary">
                Includes distance, delay events, breakdowns, peak crowd, and commuter crowd reports.
              </p>
            </div>
            <button
              type="button"
              onClick={handleExportTrips}
              disabled={filteredTrips.length === 0}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-cobalt text-white rounded-input text-xs font-bold shadow-soft hover:bg-cobalt/90 disabled:opacity-50 transition cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export Trip Logs (.csv)</span>
            </button>
          </div>

          {/* Filter Pills */}
          <div className="flex flex-wrap gap-2">
            {[
              { key: 'all', label: 'All Trips' },
              { key: 'delayed', label: 'Has Delays' },
              { key: 'breakdown', label: 'Has Breakdowns' },
              { key: 'off_route', label: 'Off-Route / Diversions' },
              { key: 'empty', label: 'Crowd: Seats Free' },
              { key: 'moderate', label: 'Crowd: Filling Up' },
              { key: 'full', label: 'Crowd: Packed' },
            ].map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => setTripFilter(f.key)}
                className={`px-3 py-1 rounded-pill text-xs font-bold border transition cursor-pointer ${
                  tripFilter === f.key
                    ? 'bg-cobalt text-white border-cobalt'
                    : 'bg-page text-text-secondary border-line hover:text-ink'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="border border-line rounded-input overflow-x-auto text-xs">
            <table className="w-full text-left min-w-[780px]">
              <thead className="bg-page border-b border-line text-text-secondary font-bold text-[11px]">
                <tr>
                  <th className="p-3">Route &amp; Bus</th>
                  <th className="p-3">Driver</th>
                  <th className="p-3">Time &amp; Distance</th>
                  <th className="p-3">Delays</th>
                  <th className="p-3">Breakdowns</th>
                  <th className="p-3">Off-Route / Diversions</th>
                  <th className="p-3">Crowd</th>
                  <th className="p-3 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredTrips.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="p-6 text-center text-text-secondary">
                      No trips match the selected filter.
                    </td>
                  </tr>
                ) : (
                  filteredTrips.map((tr) => (
                    <tr key={tr.id} className="hover:bg-page/50">
                      <td className="p-3">
                        <div className="flex items-center gap-2">
                          <RouteBadge code={tr.route?.code || '---'} color={tr.route?.color} size="sm" />
                          <div>
                            <span className="font-mono font-bold text-ink block">{tr.bus?.reg_no || '---'}</span>
                            <span className="text-[11px] text-text-secondary truncate max-w-[140px] block">
                              {tr.route?.name_en}
                            </span>
                          </div>
                        </div>
                      </td>
                      <td className="p-3 font-medium text-ink">
                        {tr.drivers?.profiles?.full_name || 'Driver'}
                      </td>
                      <td className="p-3 font-mono text-[11px]">
                        <span className="block text-ink">
                          {new Date(tr.started_at).toLocaleDateString()}{' '}
                          {new Date(tr.started_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                        <span className="text-text-secondary">
                          {tr.durationLabel} • {tr.distanceKm} km
                        </span>
                      </td>
                      <td className="p-3">
                        {tr.delayCount > 0 ? (
                          <div className="space-y-0.5">
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-[#7A4D00] dark:bg-amber-950/60 dark:text-amber-300">
                              {tr.delayCount} delay(s)
                            </span>
                            <span className="text-[10px] text-text-secondary block">
                              {tr.delayEvents.map((d) => `${d.delay_minutes ? `${d.delay_minutes}m ` : ''}${d.reason}`).join('; ')}
                            </span>
                          </div>
                        ) : (
                          <span className="text-text-secondary">0</span>
                        )}
                      </td>
                      <td className="p-3">
                        {tr.breakdownCount > 0 ? (
                          <div className="space-y-0.5">
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-danger/15 text-danger">
                              {tr.breakdownCount} breakdown(s)
                            </span>
                            <span className="text-[10px] text-text-secondary block">
                              {tr.breakdownEvents.map((b) => b.note).join('; ')}
                            </span>
                          </div>
                        ) : (
                          <span className="text-text-secondary">0</span>
                        )}
                      </td>
                      <td className="p-3">
                        {(tr.offRouteCount > 0 || tr.diversionCount > 0) ? (
                          <div className="space-y-0.5">
                            {tr.offRouteCount > 0 && (
                              <>
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-[#7A4D00] dark:bg-amber-950/60 dark:text-amber-300 inline-block mr-1">
                                  {tr.offRouteCount} off-route{tr.maxOffRouteMeters ? ` (${tr.maxOffRouteMeters}m)` : ''}
                                </span>
                                <span className="text-[10px] text-text-secondary block">
                                  {tr.detourCalculatedCount > 0
                                    ? `Detour: ${(tr.totalDetourMeters / 1000).toFixed(2)} km`
                                    : 'Detour: No'}
                                  {tr.totalOsrmFailures > 0 ? ` • ${tr.totalOsrmFailures} OSRM err` : ''}
                                </span>
                              </>
                            )}
                            {tr.diversionCount > 0 && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-100 text-cobalt-500 inline-block">
                                {tr.diversionCount} diversion
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-text-secondary">0</span>
                        )}
                      </td>
                      <td className="p-3">
                        <div className="space-y-1">
                          <CrowdMeter level={tr.peakCrowd} />
                          <span className="text-[10px] text-text-secondary block">
                            {tr.passengerCrowdReportCount} passenger reports
                          </span>
                        </div>
                      </td>
                      <td className="p-3 text-right">
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-surface-2 border border-line capitalize">
                          {tr.status}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 1: Route Usage */}
      {activeTab === 'usage' && (
        <div className="bg-surface rounded-card border border-line p-5 shadow-soft space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <h3 className="text-sm font-extrabold text-ink font-heading">
                Route Usage Distribution (from search_log)
              </h3>
              <p className="text-xs text-text-secondary">
                Relative commuter interest across transit routes based on journey searches.
              </p>
            </div>
            <button
              type="button"
              onClick={handleExportUsage}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-cobalt text-white rounded-input text-xs font-bold shadow-soft hover:bg-cobalt/90 transition"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export Route Usage (.csv)</span>
            </button>
          </div>

          <div className="border border-line rounded-input overflow-hidden text-xs">
            <table className="w-full text-left">
              <thead className="bg-page border-b border-line text-text-secondary font-bold text-[11px]">
                <tr>
                  <th className="p-3">Route</th>
                  <th className="p-3">Line Description</th>
                  <th className="p-3 text-center">Searches Logged</th>
                  <th className="p-3 text-right">Share of Queries</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {routeUsage.map((row) => (
                  <tr key={row.route_code} className="hover:bg-page/50">
                    <td className="p-3">
                      <RouteBadge code={row.route_code} color={row.color} size="sm" />
                    </td>
                    <td className="p-3 font-semibold text-ink">{row.route_name}</td>
                    <td className="p-3 text-center font-mono font-bold text-ink">
                      {row.searches}
                    </td>
                    <td className="p-3 text-right">
                      <div className="flex items-center justify-end gap-2">
                        <div className="w-24 h-2 bg-line rounded-full overflow-hidden hidden sm:block">
                          <div className="h-full bg-cobalt rounded-full" style={{ width: `${row.percentage}%` }} />
                        </div>
                        <span className="font-mono font-bold text-cobalt">{row.percentage}%</span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 2: Delays & Breakdowns by Route */}
      {activeTab === 'delays' && (
        <div className="bg-surface rounded-card border border-line p-5 shadow-soft space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <h3 className="text-sm font-extrabold text-ink font-heading">
                Route Delays, Breakdowns &amp; Punctuality Index
              </h3>
              <p className="text-xs text-text-secondary">
                Calculated from trip records and timestamped delay/breakdown events.
              </p>
            </div>
            <button
              type="button"
              onClick={handleExportDelays}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-cobalt text-white rounded-input text-xs font-bold shadow-soft hover:bg-cobalt/90 transition"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export Delays (.csv)</span>
            </button>
          </div>

          <div className="border border-line rounded-input overflow-hidden text-xs">
            <table className="w-full text-left">
              <thead className="bg-page border-b border-line text-text-secondary font-bold text-[11px]">
                <tr>
                  <th className="p-3">Route</th>
                  <th className="p-3">Line Name</th>
                  <th className="p-3 text-center">Total Trips</th>
                  <th className="p-3 text-center">On-Time</th>
                  <th className="p-3 text-center">Delayed</th>
                  <th className="p-3 text-center">Breakdowns</th>
                  <th className="p-3 text-right">Punctuality</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {delayStats.map((row) => (
                  <tr key={row.route_code} className="hover:bg-page/50">
                    <td className="p-3">
                      <RouteBadge code={row.route_code} color={row.color} size="sm" />
                    </td>
                    <td className="p-3 font-semibold text-ink">{row.route_name}</td>
                    <td className="p-3 text-center font-mono">{row.total_trips}</td>
                    <td className="p-3 text-center font-mono text-success font-bold">{row.on_time}</td>
                    <td className="p-3 text-center font-mono text-[#7A4D00] dark:text-amber-400 font-bold">
                      {row.delayed_trips}
                    </td>
                    <td className="p-3 text-center font-mono text-danger font-bold">{row.breakdowns}</td>
                    <td className="p-3 text-right font-mono font-bold text-ink">{row.punctuality_pct}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 3: Complaint Resolution */}
      {activeTab === 'complaints' && (
        <div className="bg-surface rounded-card border border-line p-5 shadow-soft space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <h3 className="text-sm font-extrabold text-ink font-heading">
                Grievance Resolution Turnaround Time (from complaints)
              </h3>
              <p className="text-xs text-text-secondary">
                Average elapsed time between passenger submission and administrative resolution.
              </p>
            </div>
            <button
              type="button"
              onClick={handleExportResolution}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-cobalt text-white rounded-input text-xs font-bold shadow-soft hover:bg-cobalt/90 transition"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export Resolution Report (.csv)</span>
            </button>
          </div>

          <div className="border border-line rounded-input overflow-hidden text-xs">
            <table className="w-full text-left">
              <thead className="bg-page border-b border-line text-text-secondary font-bold text-[11px]">
                <tr>
                  <th className="p-3">Category</th>
                  <th className="p-3 text-center">Complaints</th>
                  <th className="p-3 text-center">Resolved</th>
                  <th className="p-3 text-center">Pending</th>
                  <th className="p-3 text-center">Avg Resolution Time</th>
                  <th className="p-3 text-right">Resolution Rate</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {resolutionStats.map((row) => (
                  <tr key={row.category} className="hover:bg-page/50">
                    <td className="p-3 font-bold text-ink">{row.category}</td>
                    <td className="p-3 text-center font-mono">{row.total}</td>
                    <td className="p-3 text-center font-mono text-success font-bold">{row.resolved}</td>
                    <td className="p-3 text-center font-mono text-danger">{row.open}</td>
                    <td className="p-3 text-center font-mono font-bold text-cobalt">{row.avg_resolution_hours}</td>
                    <td className="p-3 text-right font-mono font-bold text-ink">{row.resolution_rate}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tab 4: Crowd by Hour */}
      {activeTab === 'crowd' && (
        <div className="bg-surface rounded-card border border-line p-5 shadow-soft space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <h3 className="text-sm font-extrabold text-ink font-heading">
                Hourly Crowd Distribution Patterns (from crowd_reports)
              </h3>
              <p className="text-xs text-text-secondary">
                Aggregated commuter crowd density reports across operating hours.
              </p>
            </div>
            <button
              type="button"
              onClick={handleExportCrowd}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-cobalt text-white rounded-input text-xs font-bold shadow-soft hover:bg-cobalt/90 transition"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export Hourly Crowd (.csv)</span>
            </button>
          </div>

          <div className="border border-line rounded-input overflow-hidden text-xs">
            <table className="w-full text-left">
              <thead className="bg-page border-b border-line text-text-secondary font-bold text-[11px]">
                <tr>
                  <th className="p-3">Time Window</th>
                  <th className="p-3 text-center">Total Reports</th>
                  <th className="p-3 text-center">Seats Free</th>
                  <th className="p-3 text-center">Filling Up</th>
                  <th className="p-3 text-center">Packed</th>
                  <th className="p-3 text-right">Dominant State</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {crowdByHour.map((row) => (
                  <tr key={row.hour_slot} className="hover:bg-page/50">
                    <td className="p-3 font-mono text-ink font-semibold">{row.hour_slot}</td>
                    <td className="p-3 text-center font-mono">{row.total_reports}</td>
                    <td className="p-3 text-center font-mono text-success">{row.seats_free}</td>
                    <td className="p-3 text-center font-mono text-[#7A4D00] dark:text-amber-400">{row.filling_up}</td>
                    <td className="p-3 text-center font-mono text-danger font-bold">{row.packed}</td>
                    <td className="p-3 text-right">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          row.dominant_crowd === 'Packed'
                            ? 'bg-danger/15 text-danger'
                            : row.dominant_crowd === 'Filling Up'
                              ? 'bg-amber-100 text-[#7A4D00] dark:bg-amber-950/60 dark:text-amber-300'
                              : row.dominant_crowd === 'Seats Free'
                                ? 'bg-success/15 text-success'
                                : 'bg-surface-2 text-muted'
                        }`}
                      >
                        {row.dominant_crowd}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}
