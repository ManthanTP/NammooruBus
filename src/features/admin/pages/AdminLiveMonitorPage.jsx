import { useState, useEffect, useMemo } from 'react'
import { Activity, AlertTriangle, ShieldAlert, Clock, PowerOff, RefreshCw, GitBranch } from 'lucide-react'
import { MapContainer, TileLayer, Polyline, Marker, Popup, useMap } from 'react-leaflet'
import L from 'leaflet'
import { supabase } from '@/lib/supabase'
import { useDataStore } from '@/store/dataStore'
import { useToastStore } from '@/components/ui/Toast'
import ConfirmDialog from '../components/ConfirmDialog'
import RouteBadge from '@/components/ui/RouteBadge'
import { getTileUrl } from '@/lib/mapConfig'
import { getRoutePathSync } from '@/lib/roadRouting'
import { calculateBusEta } from '@/lib/eta'
import { updateOffRouteDetour, getCachedDetour } from '@/lib/detourRouter'

const TILE_URL = getTileUrl()
const DEFAULT_LAT = parseFloat(import.meta.env.VITE_DEFAULT_LAT || '15.3647')
const DEFAULT_LNG = parseFloat(import.meta.env.VITE_DEFAULT_LNG || '75.1240')

function createLiveBusIcon(routeCode, color, isSilent, isDelayed, isBreakdown) {
  let bgColor = color || '#3451F2'
  let borderColor = '#FFFFFF'
  let label = routeCode || 'BUS'

  if (isBreakdown) {
    bgColor = '#E5484D'
    borderColor = '#FFFFFF'
  } else if (isDelayed) {
    bgColor = '#F59E0B'
  } else if (isSilent) {
    bgColor = '#6B7494'
  }

  return L.divIcon({
    html: `
      <div style="background:${bgColor};color:white;border:2px solid ${borderColor};border-radius:12px;padding:3px 6px;display:flex;align-items:center;gap:3px;box-shadow:0 3px 8px rgba(0,0,0,0.3);font-weight:800;font-size:10px;font-family:monospace;white-space:nowrap;">
        <span>🚌</span>
        <span>${label}</span>
      </div>
    `,
    className: 'admin-live-bus-marker',
    iconSize: [60, 24],
    iconAnchor: [30, 12],
  })
}

function MapAutoCenter({ trips, selectedTripId }) {
  const map = useMap()
  useEffect(() => {
    if (selectedTripId) {
      const selected = trips.find((t) => t.id === selectedTripId)
      if (selected?.position?.lat && selected?.position?.lng) {
        map.setView([selected.position.lat, selected.position.lng], 15, { animate: true })
        return
      }
    }

    const validPositions = trips
      .filter((t) => t.position?.lat && t.position?.lng)
      .map((t) => [t.position.lat, t.position.lng])

    if (validPositions.length > 0) {
      try {
        if (validPositions.length === 1) {
          map.setView(validPositions[0], 14)
        } else {
          map.fitBounds(validPositions, { padding: [50, 50], maxZoom: 15, animate: true })
        }
      } catch (e) {}
    }
  }, [trips, selectedTripId, map])
  return null
}

export default function AdminLiveMonitorPage() {
  const [trips, setTrips] = useState([])
  const [offRouteEventByTrip, setOffRouteEventByTrip] = useState({})
  const [selectedDetour, setSelectedDetour] = useState(null)
  const [loading, setLoading] = useState(true)
  const [selectedTripId, setSelectedTripId] = useState(null)
  const [filter, setFilter] = useState('all') // 'all' | 'delayed' | 'breakdown' | 'silent'
  const [endTripDialog, setEndTripDialog] = useState({ isOpen: false, trip: null })
  const [currentTime, setCurrentTime] = useState(Date.now())

  const { stops, routeStops, routes, initData } = useDataStore()
  const { addToast } = useToastStore()

  useEffect(() => {
    if (routes.length === 0 || stops.length === 0) {
      initData()
    }
  }, [routes.length, stops.length, initData])

  // Heartbeat to update seconds counter
  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(Date.now()), 5000)
    return () => clearInterval(timer)
  }, [])

  // Fetch active trips with joined position, route, bus and driver
  const fetchActiveTrips = async () => {
    try {
      let { data, error } = await supabase
        .from('trips')
        .select(`
          id,
          direction,
          status,
          crowd_level,
          started_at,
          diversion_note,
          is_off_route,
          off_route_since,
          buses (id, reg_no),
          routes (id, code, name_en, color, geometry),
          drivers (id, phone, profiles(id, full_name)),
          bus_positions (lat, lng, speed_kmh, heading, updated_at)
        `)
        .neq('status', 'ended')
        .order('started_at', { ascending: false })

      if (error && (error.message?.includes('column') || error.code === '42703')) {
        const fallback = await supabase
          .from('trips')
          .select(`
            id,
            direction,
            status,
            crowd_level,
            started_at,
            buses (id, reg_no),
            routes (id, code, name_en, color, geometry),
            drivers (id, phone, profiles(id, full_name)),
            bus_positions (lat, lng, speed_kmh, heading, updated_at)
          `)
          .neq('status', 'ended')
          .order('started_at', { ascending: false })
        data = fallback.data
        error = fallback.error
      }

      if (error) throw error

      // Normalize position field (bus_positions is 1-to-1 or array depending on Supabase relations)
      const normalized = (data || []).map((t) => {
        const pos = Array.isArray(t.bus_positions)
          ? t.bus_positions[0]
          : t.bus_positions
        return {
          ...t,
          position: pos || null,
        }
      })

      setTrips(normalized)

      const activeIds = normalized.map((t) => t.id)
      if (activeIds.length > 0) {
        const { data: evData } = await supabase
          .from('trip_events')
          .select('*')
          .in('trip_id', activeIds)
          .eq('event_type', 'off_route')
          .order('created_at', { ascending: false })
        const evMap = {}
        ;(evData || []).forEach((ev) => {
          if (!evMap[ev.trip_id]) evMap[ev.trip_id] = ev
        })
        setOffRouteEventByTrip(evMap)
      } else {
        setOffRouteEventByTrip({})
      }
    } catch (err) {
      addToast({ message: `Failed to load active fleet trips: ${err.message}`, type: 'error' })
    } finally {
      setLoading(false)
    }
  }

  // Initial load and Realtime subscriptions
  useEffect(() => {
    fetchActiveTrips()

    const channel = supabase
      .channel('admin_live_monitor')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'bus_positions' },
        () => fetchActiveTrips()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'trips' },
        () => fetchActiveTrips()
      )
      .subscribe()

    return () => {
      supabase.removeChannel(channel)
    }
  }, [])

  // Helper to categorize flags
  const enrichedTrips = useMemo(() => {
    return trips.map((t) => {
      let ageSeconds = 9999
      if (t.position?.updated_at) {
        ageSeconds = Math.max(0, Math.floor((currentTime - new Date(t.position.updated_at).getTime()) / 1000))
      }

      const isSilent = ageSeconds > 60
      const isDelayed = t.status === 'delayed'
      const isBreakdown = t.status === 'breakdown'
      const isDiversion = t.status === 'diversion'
      const isOffRoute = Boolean(t.is_off_route)
      const offRouteMinutes = isOffRoute && t.off_route_since
        ? Math.max(0, Math.floor((currentTime - new Date(t.off_route_since).getTime()) / 60000))
        : 0
      const unmarkedLongOffRoute = isOffRoute && !isDiversion && offRouteMinutes >= 10

      return {
        ...t,
        ageSeconds,
        isSilent,
        isDelayed,
        isBreakdown,
        isDiversion,
        isOffRoute,
        offRouteMinutes,
        unmarkedLongOffRoute,
      }
    })
  }, [trips, currentTime])

  const filteredTrips = useMemo(() => {
    if (filter === 'delayed') return enrichedTrips.filter((t) => t.isDelayed)
    if (filter === 'breakdown') return enrichedTrips.filter((t) => t.isBreakdown)
    if (filter === 'off_route') return enrichedTrips.filter((t) => t.isOffRoute || t.isDiversion)
    if (filter === 'silent') return enrichedTrips.filter((t) => t.isSilent)
    return enrichedTrips
  }, [enrichedTrips, filter])

  const selectedMonitorTrip = useMemo(
    () => enrichedTrips.find((t) => t.id === selectedTripId) || null,
    [enrichedTrips, selectedTripId]
  )

  const selectedMonitorRouteData = useMemo(() => {
    if (!selectedMonitorTrip) return null
    const routeId = selectedMonitorTrip.route_id || selectedMonitorTrip.routes?.id
    const routeObj = routes.find((r) => r.id === routeId) || selectedMonitorTrip.routes || null
    const rStops = routeStops
      .filter((rs) => rs.route_id === routeId)
      .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
      .map((rs) => ({
        ...rs,
        stop: stops.find((s) => s.id === rs.stop_id) || null,
      }))
      .filter((rs) => rs.stop?.lat != null && rs.stop?.lng != null)

    const resolved = getRoutePathSync(routeObj, rStops)
    const savedGeom = resolved?.polyline || []
    const directedGeom = selectedMonitorTrip.direction === 1 ? [...savedGeom].reverse() : savedGeom

    const etaInfo = selectedMonitorTrip.position?.lat != null && rStops.length > 0
      ? calculateBusEta({
          busPosition: selectedMonitorTrip.position,
          routeStops: rStops,
          direction: selectedMonitorTrip.direction || 0,
          routeGeometry: routeObj?.geometry || savedGeom,
          status: selectedMonitorTrip.status,
        })
      : null

    return {
      savedGeom,
      directedGeom,
      nextStop: etaInfo?.nextStop?.stop || null,
    }
  }, [selectedMonitorTrip, routes, routeStops, stops])

  useEffect(() => {
    if (
      !selectedMonitorTrip ||
      !(selectedMonitorTrip.isOffRoute || selectedMonitorTrip.isDiversion) ||
      !selectedMonitorTrip.position?.lat ||
      !selectedMonitorRouteData?.nextStop
    ) {
      setSelectedDetour(null)
      return
    }

    const cached = getCachedDetour(
      selectedMonitorTrip.id,
      selectedMonitorTrip.position,
      selectedMonitorRouteData.nextStop
    )
    if (cached) setSelectedDetour(cached)

    let cancelled = false
    updateOffRouteDetour({
      tripId: selectedMonitorTrip.id,
      busPos: selectedMonitorTrip.position,
      nextStop: selectedMonitorRouteData.nextStop,
      routeGeometry: selectedMonitorRouteData.savedGeom,
      direction: selectedMonitorTrip.direction || 0,
    }).then((res) => {
      if (!cancelled && res?.polyline?.length >= 2) {
        setSelectedDetour(res)
      }
    })

    return () => {
      cancelled = true
    }
  }, [selectedMonitorTrip, selectedMonitorRouteData])

  // Force End Trip
  const handleForceEndTrip = async () => {
    const trip = endTripDialog.trip
    if (!trip) return

    try {
      const { error } = await supabase
        .from('trips')
        .update({
          status: 'ended',
          ended_at: new Date().toISOString(),
        })
        .eq('id', trip.id)

      if (error) throw error

      addToast({
        message: `Trip for bus ${trip.buses?.reg_no} has been terminated.`,
        type: 'info',
      })
      setEndTripDialog({ isOpen: false, trip: null })
      fetchActiveTrips()
    } catch (err) {
      addToast({ message: `Error ending trip: ${err.message}`, type: 'error' })
    }
  }

  const unmarkedLongAlerts = enrichedTrips.filter((t) => t.unmarkedLongOffRoute)

  const counts = {
    all: enrichedTrips.length,
    delayed: enrichedTrips.filter((t) => t.isDelayed).length,
    breakdown: enrichedTrips.filter((t) => t.isBreakdown).length,
    off_route: enrichedTrips.filter((t) => t.isOffRoute || t.isDiversion).length,
    silent: enrichedTrips.filter((t) => t.isSilent).length,
  }

  return (
    <div className="space-y-6">
      {/* Unmarked Off-Route > 10 min Warning Banner */}
      {unmarkedLongAlerts.length > 0 && (
        <div className="p-3.5 bg-danger/10 border border-danger/30 rounded-card flex items-start gap-2.5 text-xs text-danger font-bold">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <div>
            <span className="block">
              Off-route warning: {unmarkedLongAlerts.length} active trip(s) off route &gt; 10 min without a marked diversion:
            </span>
            <span className="font-mono text-[11px] font-semibold">
              {unmarkedLongAlerts.map((a) => `Route ${a.routes?.code || '?'} (${a.buses?.reg_no || '---'}, ${a.offRouteMinutes}m)`).join(', ')}
            </span>
          </div>
        </div>
      )}
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-extrabold text-ink font-heading flex items-center gap-2">
            <Activity className="w-5 h-5 text-cobalt" />
            Live Network Dispatch Monitor
          </h2>
          <p className="text-xs text-text-secondary mt-0.5">
            Real-time telemetry map of active trips, signal latency health, and incident response.
          </p>
        </div>

        <button
          type="button"
          onClick={fetchActiveTrips}
          className="p-2 border border-line bg-surface hover:bg-page rounded-input text-text-secondary hover:text-ink transition self-start sm:self-auto"
          title="Refresh"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {/* Filter Tabs */}
      <div className="flex items-center gap-2 flex-wrap">
        <button
          type="button"
          onClick={() => setFilter('all')}
          className={`px-3 py-1.5 rounded-input text-xs font-bold transition flex items-center gap-1.5 ${
            filter === 'all'
              ? 'bg-cobalt text-white shadow-soft'
              : 'bg-surface border border-line text-text-secondary hover:text-ink'
          }`}
        >
          <span>All Active Trips</span>
          <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-white/20">
            {counts.all}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setFilter('delayed')}
          className={`px-3 py-1.5 rounded-input text-xs font-bold transition flex items-center gap-1.5 ${
            filter === 'delayed'
              ? 'bg-warning text-navy-900 shadow-soft'
              : 'bg-surface border border-line text-amber-text hover:bg-amber-soft/50'
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5" />
          <span>Delayed</span>
          <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-black/10">
            {counts.delayed}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setFilter('breakdown')}
          className={`px-3 py-1.5 rounded-input text-xs font-bold transition flex items-center gap-1.5 ${
            filter === 'breakdown'
              ? 'bg-danger text-white shadow-soft'
              : 'bg-surface border border-line text-danger hover:bg-danger/10'
          }`}
        >
          <ShieldAlert className="w-3.5 h-3.5" />
          <span>Breakdown</span>
          <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-white/20">
            {counts.breakdown}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setFilter('off_route')}
          className={`px-3 py-1.5 rounded-input text-xs font-bold transition flex items-center gap-1.5 ${
            filter === 'off_route'
              ? 'bg-warning text-navy-900 shadow-soft'
              : 'bg-surface border border-line text-amber-text hover:bg-amber-soft/50'
          }`}
        >
          <GitBranch className="w-3.5 h-3.5" />
          <span>Off Route / Diversion</span>
          <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-black/10">
            {counts.off_route}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setFilter('silent')}
          className={`px-3 py-1.5 rounded-input text-xs font-bold transition flex items-center gap-1.5 ${
            filter === 'silent'
              ? 'bg-text-secondary text-white shadow-soft'
              : 'bg-surface border border-line text-text-secondary hover:bg-page'
          }`}
        >
          <Clock className="w-3.5 h-3.5" />
          <span>Silent (&gt;60s)</span>
          <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-white/20">
            {counts.silent}
          </span>
        </button>
      </div>

      {/* Split View: Map + Live Trip List */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Side: Live Map */}
        <div className="lg:col-span-8 bg-surface rounded-card border border-line p-3 shadow-soft space-y-3">
          <div className="h-[520px] rounded-input overflow-hidden border border-line relative">
            <MapContainer
              center={[DEFAULT_LAT, DEFAULT_LNG]}
              zoom={13}
              className="w-full h-full"
              attributionControl={false}
            >
              <TileLayer
                url={TILE_URL}
                subdomains={['a', 'b', 'c']}
                keepBuffer={12}
                updateWhenZooming={false}
                updateWhenIdle={true}
              />
              <MapAutoCenter trips={filteredTrips} selectedTripId={selectedTripId} />

              {/* Saved route and dashed amber detour path for selected bus */}
              {selectedMonitorRouteData?.directedGeom?.length > 1 && (
                <Polyline
                  positions={selectedMonitorRouteData.directedGeom}
                  pathOptions={{
                    color: selectedMonitorTrip?.routes?.color || '#2563EB',
                    weight: 5,
                    opacity: 0.75,
                    lineCap: 'round',
                    lineJoin: 'round',
                  }}
                />
              )}
              {selectedDetour?.polyline?.length > 1 && (selectedMonitorTrip?.isOffRoute || selectedMonitorTrip?.isDiversion) && (
                <>
                  <Polyline
                    positions={selectedDetour.polyline}
                    pathOptions={{
                      color: '#FFFFFF',
                      weight: 7.5,
                      dashArray: selectedDetour.isFallbackStraight ? '3, 7' : '10, 8',
                      opacity: 0.95,
                      lineCap: 'round',
                      lineJoin: 'round',
                    }}
                  />
                  <Polyline
                    positions={selectedDetour.polyline}
                    pathOptions={{
                      color: '#F59E0B',
                      weight: 5,
                      dashArray: selectedDetour.isFallbackStraight ? '3, 7' : '10, 8',
                      opacity: 1,
                      lineCap: 'round',
                      lineJoin: 'round',
                    }}
                  />
                </>
              )}

              {filteredTrips.map((t) => {
                if (!t.position?.lat || !t.position?.lng) return null

                return (
                  <Marker
                    key={t.id}
                    position={[t.position.lat, t.position.lng]}
                    icon={createLiveBusIcon(
                      t.routes?.code,
                      t.routes?.color,
                      t.isSilent,
                      t.isDelayed,
                      t.isBreakdown
                    )}
                    eventHandlers={{
                      click: () => setSelectedTripId(t.id),
                    }}
                  >
                    <Popup>
                      <div className="text-xs p-1 space-y-1 font-body">
                        <div className="font-bold text-ink flex items-center gap-1.5">
                          <span>Route {t.routes?.code}</span>
                          <span className="font-normal text-text-secondary">
                            ({t.buses?.reg_no})
                          </span>
                        </div>
                        <div className="text-[11px] text-text-secondary">
                          Driver: {t.drivers?.profiles?.full_name || 'Assigned Driver'}
                        </div>
                        <div className="text-[11px] font-mono">
                          Speed: {Math.round(t.position.speed_kmh || 0)} km/h &bull; Signal: {t.ageSeconds}s ago
                        </div>
                        <button
                          type="button"
                          onClick={() => setEndTripDialog({ isOpen: true, trip: t })}
                          className="mt-2 w-full py-1 bg-danger text-white rounded text-[11px] font-bold"
                        >
                          Force End Trip
                        </button>
                      </div>
                    </Popup>
                  </Marker>
                )
              })}
            </MapContainer>
          </div>
        </div>

        {/* Right Side: Trips Panel */}
        <div className="lg:col-span-4 space-y-3 max-h-[550px] overflow-y-auto pr-1">
          {filteredTrips.length === 0 ? (
            <div className="bg-surface rounded-card border border-line p-8 text-center text-xs text-text-secondary shadow-soft">
              No active bus trips match the selected filter.
            </div>
          ) : (
            filteredTrips.map((t) => {
              const isSelected = selectedTripId === t.id
              return (
                <div
                  key={t.id}
                  onClick={() => setSelectedTripId(t.id)}
                  className={`p-4 bg-surface rounded-card border transition cursor-pointer shadow-soft space-y-3 ${
                    isSelected
                      ? 'border-cobalt ring-1 ring-cobalt'
                      : 'border-line hover:border-text-secondary'
                  }`}
                >
                  {/* Top row: Route Badge + Status Chips */}
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <RouteBadge
                        code={t.routes?.code || '---'}
                        color={t.routes?.color}
                        size="sm"
                      />
                      <span className="font-mono font-bold text-xs text-ink">
                        {t.buses?.reg_no}
                      </span>
                    </div>

                    <div className="flex items-center gap-1 flex-wrap">
                      {t.isBreakdown && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-danger text-white">
                          Breakdown
                        </span>
                      )}
                      {t.isDiversion && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-100 text-cobalt-500">
                          Diversion
                        </span>
                      )}
                      {t.isOffRoute && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-[#7A4D00]">
                          Off route {t.offRouteMinutes > 0 ? `(${t.offRouteMinutes}m)` : ''}
                        </span>
                      )}
                      {t.isDelayed && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-warning text-ink">
                          Delayed
                        </span>
                      )}
                      {t.isSilent ? (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-line text-text-secondary">
                          Silent ({t.ageSeconds}s)
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-success/15 text-success">
                          Live
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Route title & Driver */}
                  <div>
                    <h4 className="text-xs font-bold text-ink truncate">
                      {t.routes?.name_en || 'Active Route'}
                    </h4>
                    <span className="text-[11px] text-text-secondary block">
                      Driver: {t.drivers?.profiles?.full_name || 'Driver'} {t.drivers?.phone ? `(${t.drivers.phone})` : ''}
                    </span>
                    {(t.isOffRoute || t.isDiversion) && (() => {
                      const ev = offRouteEventByTrip[t.id]
                      const liveDetourM = isSelected && selectedDetour?.distanceMeters ? Math.round(selectedDetour.distanceMeters) : null
                      const distM = ev?.detour_distance_m ?? liveDetourM
                      return (
                        <span className="text-[10px] font-mono text-[#7A4D00] dark:text-amber-300 block mt-0.5">
                          {ev?.max_distance_m ? `Max ${ev.max_distance_m}m off route` : 'Off route active'}
                          {distM != null ? ` • Detour ${(distM / 1000).toFixed(2)} km` : ''}
                          {ev?.osrm_failures > 0 ? ` • ${ev.osrm_failures} OSRM fail` : ''}
                        </span>
                      )
                    })()}
                  </div>

                  {/* Telemetry info & Action */}
                  <div className="flex items-center justify-between pt-2 border-t border-line text-[11px]">
                    <span className="font-mono text-text-secondary">
                      Speed: <strong className="text-ink">{Math.round(t.position?.speed_kmh || 0)} km/h</strong>
                    </span>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        setEndTripDialog({ isOpen: true, trip: t })
                      }}
                      className="flex items-center gap-1 px-2.5 py-1 text-danger hover:bg-danger/10 rounded-input text-xs font-bold transition"
                      title="Force End Trip"
                    >
                      <PowerOff className="w-3.5 h-3.5" />
                      <span>End Trip</span>
                    </button>
                  </div>
                </div>
              )
            })
          )}
        </div>
      </div>

      {/* Force End Trip Dialog */}
      <ConfirmDialog
        isOpen={endTripDialog.isOpen}
        title="Force End Active Trip"
        message={`Are you sure you want to forcibly terminate the active trip for bus ${endTripDialog.trip?.buses?.reg_no} on Route ${endTripDialog.trip?.routes?.code}? This will immediately remove it from the live passenger tracking map.`}
        confirmLabel="Force End"
        variant="danger"
        onConfirm={handleForceEndTrip}
        onCancel={() => setEndTripDialog({ isOpen: false, trip: null })}
      />
    </div>
  )
}
