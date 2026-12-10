import { useState, useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Calendar,
  Download,
  Printer,
  Bus,
  FileSpreadsheet,
  AlertTriangle,
  ShieldAlert,
  Users,
  GitBranch,
} from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/store/authStore'
import { useDataStore } from '@/store/dataStore'
import { buildTripReport, buildTripReportsSummary, buildDriverTripsCsv } from '@/lib/tripReport'
import RouteBadge from '@/components/ui/RouteBadge'
import StatTile from '@/components/ui/StatTile'
import CrowdMeter from '@/components/ui/CrowdMeter'
import SegmentedControl from '@/components/ui/SegmentedControl'

export default function DriverHistoryPage() {
  const { t } = useTranslation()
  const { user, profile } = useAuthStore()
  const { routeStops, initData } = useDataStore()

  const [driverRow, setDriverRow] = useState(null)
  const [rangeType, setRangeType] = useState('7d') // '7d' | '30d' | 'custom'
  const [customFrom, setCustomFrom] = useState(() => {
    const d = new Date()
    d.setDate(d.getDate() - 7)
    return d.toISOString().split('T')[0]
  })
  const [customTo, setCustomTo] = useState(() => {
    return new Date().toISOString().split('T')[0]
  })

  const [dailyReport, setDailyReport] = useState([])
  const [trips, setTrips] = useState([])
  const [eventsByTrip, setEventsByTrip] = useState({})
  const [crowdReportsByTrip, setCrowdReportsByTrip] = useState({})
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    initData()
  }, [initData])

  const { fromIso, toIso } = useMemo(() => {
    const now = new Date()
    let from = new Date()
    if (rangeType === '7d') {
      from.setDate(now.getDate() - 7)
    } else if (rangeType === '30d') {
      from.setDate(now.getDate() - 30)
    } else if (rangeType === 'custom') {
      from = new Date(customFrom || now)
      from.setHours(0, 0, 0, 0)
      const to = new Date(customTo || now)
      to.setHours(23, 59, 59, 999)
      return { fromIso: from.toISOString(), toIso: to.toISOString() }
    }
    from.setHours(0, 0, 0, 0)
    return { fromIso: from.toISOString(), toIso: now.toISOString() }
  }, [rangeType, customFrom, customTo])

  useEffect(() => {
    if (!user) return

    const fetchData = async () => {
      setLoading(true)
      try {
        const { data: dRow } = await supabase
          .from('drivers')
          .select('*, bus:buses(*)')
          .eq('profile_id', user.id)
          .maybeSingle()

        setDriverRow(dRow)

        if (dRow?.id) {
          const { data: reportData, error: reportErr } = await supabase.rpc('driver_report', {
            p_from: fromIso,
            p_to: toIso,
          })
          setDailyReport(!reportErr && reportData ? reportData : [])

          const { data: tripsData, error: tripsErr } = await supabase
            .from('trips')
            .select('*, route:routes(*), bus:buses(*)')
            .eq('driver_id', dRow.id)
            .gte('started_at', fromIso)
            .lte('started_at', toIso)
            .order('started_at', { ascending: false })

          const loadedTrips = !tripsErr && tripsData ? tripsData : []
          setTrips(loadedTrips)

          const tripIds = loadedTrips.map((tr) => tr.id)
          if (tripIds.length > 0) {
            const [eventsRes, crowdRes] = await Promise.all([
              supabase.from('trip_events').select('*').in('trip_id', tripIds).order('created_at', { ascending: true }),
              supabase.from('crowd_reports').select('*').in('trip_id', tripIds).order('created_at', { ascending: true }),
            ])

            const evMap = {}
            ;(eventsRes.data || []).forEach((ev) => {
              if (!evMap[ev.trip_id]) evMap[ev.trip_id] = []
              evMap[ev.trip_id].push(ev)
            })
            setEventsByTrip(evMap)

            const crMap = {}
            ;(crowdRes.data || []).forEach((cr) => {
              if (!crMap[cr.trip_id]) crMap[cr.trip_id] = []
              crMap[cr.trip_id].push(cr)
            })
            setCrowdReportsByTrip(crMap)
          } else {
            setEventsByTrip({})
            setCrowdReportsByTrip({})
          }
        }
      } catch (err) {
        console.warn('Error loading driver history:', err)
      } finally {
        setLoading(false)
      }
    }

    fetchData()
  }, [user, fromIso, toIso])

  const routeDistanceMap = useMemo(() => {
    const map = {}
    ;(routeStops || []).forEach((rs) => {
      map[rs.route_id] = (map[rs.route_id] || 0) + (Number(rs.dist_km) || 0)
    })
    return map
  }, [routeStops])

  const tripReports = useMemo(() => {
    return trips.map((tr) =>
      buildTripReport(
        tr,
        eventsByTrip[tr.id] || [],
        crowdReportsByTrip[tr.id] || [],
        routeDistanceMap[tr.route_id] || 0
      )
    )
  }, [trips, eventsByTrip, crowdReportsByTrip, routeDistanceMap])

  const summary = useMemo(() => buildTripReportsSummary(tripReports), [tripReports])

  const handleDownloadCsv = () => {
    if (tripReports.length === 0) return
    const csvContent = buildDriverTripsCsv(tripReports)
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.setAttribute('download', `driver-report-${fromIso.slice(0, 10)}-to-${toIso.slice(0, 10)}.csv`)
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  const handlePrint = () => {
    window.print()
  }

  const driverName = profile?.full_name || user?.user_metadata?.full_name || user?.email?.split('@')[0] || 'Driver'
  const busNumber = driverRow?.bus?.reg_no || 'No bus assigned'

  const formatDateTime = (iso) => {
    if (!iso) return '--'
    const d = new Date(iso)
    return `${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
  }

  return (
    <div className="flex-1 flex flex-col space-y-5 pb-8 text-left">
      {/* Print Stylesheet */}
      <style>{`
        @media print {
          body { background: #FFFFFF !important; color: #050F45 !important; }
          .no-print { display: none !important; }
          .print-clean { background: transparent !important; color: #050F45 !important; border-color: #D9E2F7 !important; box-shadow: none !important; }
          .print-text-dark { color: #050F45 !important; }
        }
      `}</style>

      {/* Header with Actions */}
      <div className="flex items-center justify-between pb-2 border-b border-line no-print">
        <h1 className="font-extrabold text-base text-text font-heading">
          {t('driver.history_title', 'Driver History & Reports')}
        </h1>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleDownloadCsv}
            disabled={tripReports.length === 0}
            className="px-3 py-1.5 rounded-pill bg-surface border border-line text-text shadow-soft hover:bg-surface-2 disabled:opacity-40 transition text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            title="Download CSV"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">CSV</span>
          </button>
          <button
            type="button"
            onClick={handlePrint}
            className="px-3 py-1.5 rounded-pill bg-surface border border-line text-text shadow-soft hover:bg-surface-2 transition text-xs font-bold flex items-center gap-1.5 cursor-pointer"
            title="Print / Save PDF"
          >
            <Printer className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Print</span>
          </button>
        </div>
      </div>

      {/* Driver Info Header Card */}
      <div className="p-4 bg-surface rounded-card border border-line shadow-soft flex items-center justify-between print-clean">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-surface-2 text-brand flex items-center justify-center shrink-0">
            <Bus className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-sm font-extrabold text-text font-heading print-text-dark">{driverName}</h2>
            <p className="text-xs text-muted font-mono print-text-dark">
              Assigned Bus: <strong className="text-text">{busNumber}</strong>
            </p>
          </div>
        </div>
        <div className="text-right">
          <span className="text-[10px] uppercase font-bold text-muted block print-text-dark">Total Trips</span>
          <span className="text-base font-extrabold text-text font-heading print-text-dark">{summary.totalTrips}</span>
        </div>
      </div>

      {/* Date Range Filter (no-print) */}
      <div className="space-y-2 no-print">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold uppercase tracking-wider text-muted">Filter Date Range</span>
          <SegmentedControl
            options={[
              { key: '7d', label: '7 Days' },
              { key: '30d', label: '30 Days' },
              { key: 'custom', label: 'Custom' },
            ]}
            value={rangeType}
            onChange={setRangeType}
            ariaLabel="Date range filter"
          />
        </div>

        {rangeType === 'custom' && (
          <div className="grid grid-cols-2 gap-2 p-3 bg-surface border border-line rounded-input shadow-soft animate-fadeIn">
            <div>
              <label className="block text-[10px] uppercase font-bold text-muted mb-1">From Date</label>
              <input
                type="date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="w-full h-10 px-2 bg-surface-2 border border-line rounded-input text-xs text-text focus:outline-none focus:border-brand"
              />
            </div>
            <div>
              <label className="block text-[10px] uppercase font-bold text-muted mb-1">To Date</label>
              <input
                type="date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                className="w-full h-10 px-2 bg-surface-2 border border-line rounded-input text-xs text-text focus:outline-none focus:border-brand"
              />
            </div>
          </div>
        )}
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <StatTile label="Total Trips" value={summary.totalTrips} variant="gradient" />
        <StatTile label="Hours Driven" value={`${summary.totalHours}h`} />
        <StatTile label="Delayed Trips" value={summary.delayedCount} />
        <StatTile label="Breakdowns" value={summary.breakdownCount} />
      </div>

      {/* Daily Aggregation Table */}
      {dailyReport && dailyReport.length > 0 && (
        <div className="p-4 bg-surface border border-line rounded-card space-y-3 shadow-soft print-clean">
          <h3 className="text-xs font-extrabold uppercase tracking-wider text-text print-text-dark">
            Daily Shift Summary
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead>
                <tr className="border-b border-line text-muted text-[10px] uppercase print-text-dark">
                  <th className="py-2.5 pr-3 font-bold">Date</th>
                  <th className="py-2.5 px-3 font-bold">Trips</th>
                  <th className="py-2.5 px-3 font-bold">Time</th>
                  <th className="py-2.5 px-3 font-bold">Delayed</th>
                  <th className="py-2.5 pl-3 font-bold">Breakdowns</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {dailyReport.map((row, idx) => (
                  <tr key={idx} className={idx % 2 === 1 ? 'bg-surface-2/40 print-clean' : 'print-clean'}>
                    <td className="py-2.5 pr-3 font-mono font-bold text-text print-text-dark">
                      {row.report_date}
                    </td>
                    <td className="py-2.5 px-3 text-text print-text-dark font-medium">{row.trips_count}</td>
                    <td className="py-2.5 px-3 text-text print-text-dark font-medium">
                      {Math.floor(row.total_minutes / 60)}h {Math.round(row.total_minutes % 60)}m
                    </td>
                    <td className="py-2.5 px-3 text-[#7A4D00] dark:text-amber-400 font-bold print-text-dark">{row.delayed_count}</td>
                    <td className="py-2.5 pl-3 text-danger font-bold print-text-dark">{row.breakdown_count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Detailed Trip List with Events, Crowd Timeline, Distance */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-extrabold uppercase tracking-wider text-text print-text-dark">
            Trip Logs ({tripReports.length})
          </h3>
          <button
            type="button"
            onClick={handleDownloadCsv}
            disabled={tripReports.length === 0}
            className="text-[11px] font-bold text-brand hover:underline flex items-center gap-1 no-print disabled:opacity-50 cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>Download CSV</span>
          </button>
        </div>

        {loading ? (
          <div className="flex items-center justify-center p-8">
            <div className="w-8 h-8 border-4 border-brand border-t-transparent rounded-full animate-spin" />
          </div>
        ) : tripReports.length > 0 ? (
          <div className="space-y-3">
            {tripReports.map((r) => (
              <div
                key={r.id}
                className="p-4 bg-surface border border-line rounded-card shadow-soft space-y-3 text-left print-clean"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <RouteBadge code={r.route?.code} color={r.route?.color} size="sm" />
                    <span className="text-xs font-bold text-text truncate print-text-dark">
                      {r.route?.name_en}
                    </span>
                  </div>
                  <span
                    className={`text-[10px] font-bold px-2 py-0.5 rounded-pill capitalize shrink-0 ${
                      r.status === 'ended'
                        ? 'bg-surface-2 text-muted'
                        : r.status === 'delayed'
                          ? 'bg-amber-100 text-[#7A4D00] dark:bg-amber-950/60 dark:text-amber-300'
                          : r.status === 'breakdown'
                            ? 'bg-danger/10 text-danger'
                            : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                    }`}
                  >
                    {r.status}
                  </span>
                </div>

                {/* Start / End / Duration / Distance */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-line text-[11px] text-muted print-text-dark">
                  <div>
                    <span className="block text-[9px] uppercase font-bold text-muted">Start / End</span>
                    <span className="font-mono text-text print-text-dark block">
                      {formatDateTime(r.started_at)}
                    </span>
                    <span className="font-mono text-[10px] text-muted block">
                      &rarr; {r.ended_at ? new Date(r.ended_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Ongoing'}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[9px] uppercase font-bold text-muted">Duration &amp; Distance</span>
                    <span className="font-mono font-bold text-brand print-text-dark">
                      {r.durationLabel} • {r.distanceKm} km
                    </span>
                  </div>
                  <div>
                    <span className="block text-[9px] uppercase font-bold text-muted">Bus / Direction</span>
                    <span className="font-mono font-bold text-text print-text-dark">
                      {r.bus?.reg_no || '---'} ({r.direction === 1 ? 'Return' : 'Forward'})
                    </span>
                  </div>
                  <div>
                    <span className="block text-[9px] uppercase font-bold text-muted">Peak Crowd ({r.passengerCrowdReportCount} reports)</span>
                    <div className="mt-0.5">
                      <CrowdMeter level={r.peakCrowd} />
                    </div>
                  </div>
                </div>

                {/* Delay Events */}
                {r.delayEvents.length > 0 && (
                  <div className="p-2.5 bg-amber-100/60 dark:bg-amber-950/30 rounded-input border border-amber-500/30 space-y-1 text-[11px] print-clean">
                    <div className="font-bold text-[#7A4D00] dark:text-amber-300 flex items-center gap-1">
                      <AlertTriangle className="w-3.5 h-3.5" />
                      <span>Delay Events ({r.delayEvents.length})</span>
                    </div>
                    {r.delayEvents.map((ev, idx) => (
                      <div key={ev.id || idx} className="text-text font-mono text-[10.5px] print-text-dark">
                        • {new Date(ev.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        {ev.delay_minutes ? ` (+${ev.delay_minutes} min)` : ''} — {ev.reason}
                      </div>
                    ))}
                  </div>
                )}

                {/* Breakdown Events */}
                {r.breakdownEvents.length > 0 && (
                  <div className="p-2.5 bg-danger/10 rounded-input border border-danger/30 space-y-1 text-[11px] print-clean">
                    <div className="font-bold text-danger flex items-center gap-1">
                      <ShieldAlert className="w-3.5 h-3.5" />
                      <span>Breakdown Events ({r.breakdownEvents.length})</span>
                    </div>
                    {r.breakdownEvents.map((ev, idx) => (
                      <div key={ev.id || idx} className="text-text font-mono text-[10.5px] print-text-dark">
                        • {new Date(ev.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} — {ev.note}
                      </div>
                    ))}
                  </div>
                )}

                {/* Diversion Events */}
                {r.diversionEvents?.length > 0 && (
                  <div className="p-2.5 bg-amber-100/60 dark:bg-amber-950/30 rounded-input border border-amber-500/30 space-y-1 text-[11px] print-clean">
                    <div className="font-bold text-[#7A4D00] dark:text-amber-300 flex items-center gap-1">
                      <GitBranch className="w-3.5 h-3.5" />
                      <span>Diversions ({r.diversionEvents.length})</span>
                    </div>
                    {r.diversionEvents.map((ev, idx) => (
                      <div key={ev.id || idx} className="text-text font-mono text-[10.5px] print-text-dark">
                        • {new Date(ev.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} — {ev.note}
                      </div>
                    ))}
                  </div>
                )}

                {/* Off-Route Events */}
                {r.offRouteEvents?.length > 0 && (
                  <div className="p-2.5 bg-sky-50 dark:bg-surface-2 rounded-input border border-line space-y-1 text-[11px] print-clean">
                    <div className="font-bold text-[#7A4D00] dark:text-amber-300 flex items-center gap-1">
                      <GitBranch className="w-3.5 h-3.5" />
                      <span>Off-Route Incidents ({r.offRouteEvents.length})</span>
                    </div>
                    {r.offRouteEvents.map((ev, idx) => (
                      <div key={ev.id || idx} className="text-text font-mono text-[10.5px] print-text-dark">
                        • {new Date(ev.started_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        {ev.ended_at ? ` – ${new Date(ev.ended_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ' (Ongoing)'}
                        {ev.max_distance_m != null ? ` • Max ${ev.max_distance_m}m off route` : ''}
                        {ev.detour_calculated
                          ? ` • Detour ${ev.detour_distance_m != null ? `${(ev.detour_distance_m / 1000).toFixed(2)} km` : 'yes'}`
                          : ' • No detour'}
                        {ev.osrm_failures > 0 ? ` • ${ev.osrm_failures} OSRM fail` : ''}
                      </div>
                    ))}
                  </div>
                )}

                {/* Crowd Timeline */}
                {r.crowdTimeline.length > 0 && (
                  <div className="pt-2 border-t border-line/60 space-y-1 text-[10.5px]">
                    <div className="font-bold text-muted flex items-center gap-1 uppercase text-[9.5px]">
                      <Users className="w-3 h-3" />
                      <span>Crowd Timeline</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {r.crowdTimeline.map((c, idx) => (
                        <span
                          key={idx}
                          className="px-2 py-0.5 rounded-pill bg-surface-2 border border-line font-mono text-[10px] text-text print-clean"
                        >
                          {new Date(c.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} ({c.source}): {c.level}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="p-8 text-center bg-surface border border-line rounded-card shadow-soft print-clean">
            <Calendar className="w-8 h-8 text-muted/40 mx-auto mb-2" />
            <p className="text-xs text-muted print-text-dark">No trips found in this date range.</p>
          </div>
        )}
      </div>
    </div>
  )
}
