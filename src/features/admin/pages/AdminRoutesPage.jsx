import { useState, useEffect } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  Route as RouteIcon,
  Plus,
  Edit2,
  Trash2,
  RefreshCw,
  ArrowLeftRight,
  ArrowRight,
  Wand2,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { normalizePolylineCoords } from '@/lib/geo'
import { getRoutePath, toGeoJsonLineString } from '@/lib/roadRouting'
import { useDataStore } from '@/store/dataStore'
import { useToastStore } from '@/components/ui/Toast'
import DataTable from '../components/DataTable'
import ConfirmDialog from '../components/ConfirmDialog'
import RouteBadge from '@/components/ui/RouteBadge'

function hasValidRoadPath(route, stopsCount = 0) {
  const pts = normalizePolylineCoords(route?.geometry)
  if (pts.length < 2) return false
  if (stopsCount >= 3 && pts.length <= stopsCount + 2) return false
  return true
}

export default function AdminRoutesPage() {
  const [routes, setRoutes] = useState([])
  const [loading, setLoading] = useState(true)
  const [generatingRouteId, setGeneratingRouteId] = useState(null)
  const [generatingAll, setGeneratingAll] = useState(false)
  const [bulkProgress, setBulkProgress] = useState(null)
  const [deleteDialog, setDeleteDialog] = useState({ isOpen: false, route: null })

  const navigate = useNavigate()
  const { addToast } = useToastStore()
  const { initData } = useDataStore()

  const fetchRoutes = async () => {
    setLoading(true)
    try {
      const { data, error } = await supabase
        .from('routes')
        .select(`
          *,
          route_stops (count)
        `)
        .order('code', { ascending: true })

      if (error) throw error

      const formatted = (data || [])
        .map((r) => {
          const stopsCount = r.route_stops?.[0]?.count || 0
          return {
            ...r,
            stops_count: stopsCount,
            has_road_path: hasValidRoadPath(r, stopsCount),
          }
        })
        .sort((a, b) => {
          if (a.has_road_path !== b.has_road_path) {
            return a.has_road_path ? 1 : -1 // Missing paths listed on top
          }
          return String(a.code || '').localeCompare(String(b.code || ''))
        })

      setRoutes(formatted)
    } catch (err) {
      addToast({ message: `Failed to load routes: ${err.message}`, type: 'error' })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchRoutes()
  }, [])

  const generateAndSaveRoadPathForRoute = async (route) => {
    const { data: rsRows, error: rsErr } = await supabase
      .from('route_stops')
      .select('seq, stop:stops(id, lat, lng)')
      .eq('route_id', route.id)
      .order('seq', { ascending: true })

    if (rsErr) throw rsErr

    const validStops = (rsRows || [])
      .filter((item) => item?.stop && Number.isFinite(Number(item.stop.lat)) && Number.isFinite(Number(item.stop.lng)))

    if (validStops.length < 2) {
      return { ok: false, reason: 'Needs at least 2 stops' }
    }

    const res = await getRoutePath(route, validStops, { forceRefresh: true })
    if (res.isApproximate || !res.polyline || res.polyline.length < 2) {
      return { ok: false, reason: 'OSRM could not compute road geometry' }
    }

    const geojson = toGeoJsonLineString(res.polyline)
    const { error: updateErr } = await supabase
      .from('routes')
      .update({ geometry: geojson })
      .eq('id', route.id)

    if (updateErr) throw updateErr
    return { ok: true, points: res.polyline.length }
  }

  const handleGenerateSingle = async (route) => {
    setGeneratingRouteId(route.id)
    try {
      const result = await generateAndSaveRoadPathForRoute(route)
      if (result.ok) {
        addToast({
          message: `Road path generated & saved for Route ${route.code} (${result.points} pts)`,
          type: 'success',
        })
        await fetchRoutes()
        initData()
      } else {
        addToast({
          message: `Route ${route.code}: ${result.reason}`,
          type: 'warning',
        })
      }
    } catch (err) {
      addToast({ message: `Failed for Route ${route.code}: ${err.message}`, type: 'error' })
    } finally {
      setGeneratingRouteId(null)
    }
  }

  const handleGenerateAll = async () => {
    if (routes.length === 0) return
    setGeneratingAll(true)
    const targets = [...routes]
    setBulkProgress({ done: 0, total: targets.length })
    let succeeded = 0
    let failed = 0

    try {
      for (let i = 0; i < targets.length; i++) {
        const route = targets[i]
        try {
          const result = await generateAndSaveRoadPathForRoute(route)
          if (result.ok) succeeded++
          else failed++
        } catch (_) {
          failed++
        }
        setBulkProgress({ done: i + 1, total: targets.length })
      }

      await fetchRoutes()
      initData()

      addToast({
        message:
          failed === 0
            ? `Generated road paths for all ${succeeded} routes!`
            : `Updated ${succeeded} routes (${failed} failed or had < 2 stops).`,
        type: failed === 0 ? 'success' : 'warning',
      })
    } finally {
      setGeneratingAll(false)
      setBulkProgress(null)
    }
  }

  const handleConfirmDelete = async () => {
    const route = deleteDialog.route
    if (!route) return

    try {
      const { error } = await supabase.from('routes').delete().eq('id', route.id)
      if (error) throw error

      addToast({ message: `Deleted route ${route.code}`, type: 'success' })
      setDeleteDialog({ isOpen: false, route: null })
      fetchRoutes()
    } catch (err) {
      addToast({ message: `Failed to delete route: ${err.message}`, type: 'error' })
    }
  }

  const missingCount = routes.filter((r) => !r.has_road_path).length

  const columns = [
    {
      key: 'code',
      label: 'Badge / Code',
      sortable: true,
      render: (val, row) => (
        <div className="flex items-center gap-2">
          <RouteBadge code={val} color={row.color} size="sm" />
          <span className="font-mono font-bold text-xs text-ink">{val}</span>
        </div>
      ),
    },
    {
      key: 'name_en',
      label: 'Route Title',
      sortable: true,
      render: (val, row) => (
        <div>
          <span className="font-bold text-ink">{val}</span>
          {row.name_kn && (
            <span className="block text-[11px] text-text-secondary">{row.name_kn}</span>
          )}
        </div>
      ),
    },
    {
      key: 'stops_count',
      label: 'Stops',
      sortable: true,
      render: (val) => (
        <span className="font-semibold text-xs text-ink">
          {val} {val === 1 ? 'stop' : 'stops'}
        </span>
      ),
    },
    {
      key: 'has_road_path',
      label: 'Road Path',
      sortable: true,
      render: (val) => (
        <span
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold ${
            val
              ? 'bg-success/15 text-success'
              : 'bg-amber-100 text-[#7A4D00] dark:bg-amber-950/60 dark:text-amber-300'
          }`}
        >
          {val ? <CheckCircle2 className="w-3 h-3" /> : <AlertCircle className="w-3 h-3" />}
          <span>{val ? 'Road path: Ready' : 'Road path: Missing'}</span>
        </span>
      ),
    },
    {
      key: 'two_way',
      label: 'Direction',
      sortable: true,
      render: (val) => (
        <div className="flex items-center gap-1.5 text-xs text-text-secondary font-medium">
          {val ? (
            <>
              <ArrowLeftRight className="w-3.5 h-3.5 text-cobalt" />
              <span>Two-way</span>
            </>
          ) : (
            <>
              <ArrowRight className="w-3.5 h-3.5 text-text-secondary" />
              <span>One-way</span>
            </>
          )}
        </div>
      ),
    },
    {
      key: 'active',
      label: 'Status',
      sortable: true,
      render: (val) => (
        <span
          className={`inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold ${
            val ? 'bg-success/15 text-success' : 'bg-line text-text-secondary'
          }`}
        >
          {val ? 'Active' : 'Inactive'}
        </span>
      ),
    },
    {
      key: 'actions',
      label: 'Actions',
      sortable: false,
      render: (_, row) => {
        const isRowGenerating = generatingRouteId === row.id
        return (
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => handleGenerateSingle(row)}
              disabled={isRowGenerating || generatingAll || row.stops_count < 2}
              className="inline-flex items-center gap-1 px-2.5 py-1 border border-line bg-surface-2 hover:border-cobalt text-cobalt rounded-input text-[11px] font-bold transition disabled:opacity-50 cursor-pointer whitespace-nowrap"
              title="Generate road path from OSRM"
            >
              <Wand2 className={`w-3 h-3 ${isRowGenerating ? 'animate-spin' : ''}`} />
              <span>{isRowGenerating ? 'Generating...' : 'Generate road path'}</span>
            </button>
            <Link
              to={`/12345678/admin/routes/${row.id}`}
              className="p-1.5 hover:bg-cobalt-tint text-cobalt rounded-input transition"
              title="Edit Route"
            >
              <Edit2 className="w-4 h-4" />
            </Link>
            <button
              type="button"
              onClick={() => setDeleteDialog({ isOpen: true, route: row })}
              className="p-1.5 hover:bg-danger/10 text-danger rounded-input transition"
              title="Delete Route"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        )
      },
    },
  ]

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-xl font-extrabold text-ink font-heading flex items-center gap-2">
            <RouteIcon className="w-5 h-5 text-cobalt" />
            Transit Routes
            {missingCount > 0 && (
              <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-[#7A4D00] dark:bg-amber-950/60 dark:text-amber-300">
                {missingCount} missing road path
              </span>
            )}
          </h2>
          <p className="text-xs text-text-secondary mt-0.5">
            Configure line codes, terminal destinations, bidirectional operations, and OSRM road paths.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={handleGenerateAll}
            disabled={generatingAll || routes.length === 0}
            className="flex items-center gap-1.5 px-3.5 py-2 border border-line bg-surface hover:border-cobalt text-cobalt text-xs font-bold rounded-input shadow-xs transition disabled:opacity-50 cursor-pointer"
          >
            <Wand2 className={`w-3.5 h-3.5 ${generatingAll ? 'animate-spin' : ''}`} />
            <span>
              {generatingAll && bulkProgress
                ? `Generating (${bulkProgress.done}/${bulkProgress.total})...`
                : 'Generate for all routes'}
            </span>
          </button>
          <button
            type="button"
            onClick={fetchRoutes}
            className="p-2 border border-line bg-surface hover:bg-page rounded-input text-text-secondary hover:text-ink transition cursor-pointer"
            title="Refresh"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => navigate('/12345678/admin/routes/new')}
            className="flex items-center gap-1.5 px-4 py-2 bg-cobalt text-white text-xs font-bold rounded-input shadow-soft hover:bg-cobalt/90 transition cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add Route</span>
          </button>
        </div>
      </div>

      {/* Table */}
      <DataTable
        columns={columns}
        data={routes}
        searchKey={(row, q) =>
          row.code?.toLowerCase().includes(q) ||
          row.name_en?.toLowerCase().includes(q) ||
          row.name_kn?.toLowerCase().includes(q)
        }
        searchPlaceholder="Search routes by code or name..."
        pageSize={10}
        emptyMessage="No routes configured yet. Click 'Add Route' to create one."
      />

      {/* Confirm Delete Dialog */}
      <ConfirmDialog
        isOpen={deleteDialog.isOpen}
        title="Delete Transit Route"
        message={`Are you sure you want to permanently delete route "${deleteDialog.route?.code} - ${deleteDialog.route?.name_en}"? Associated route stops and schedules will also be removed.`}
        confirmLabel="Delete Route"
        variant="danger"
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeleteDialog({ isOpen: false, route: null })}
      />
    </div>
  )
}
