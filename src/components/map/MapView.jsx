import { useState, useEffect, useRef, useMemo } from 'react'
import { MapContainer, TileLayer, Polyline, Marker, Circle, useMap, useMapEvents } from 'react-leaflet'
import L from 'leaflet'
import { useTranslation } from 'react-i18next'
import { Eye, EyeOff, X } from 'lucide-react'
import { useMapStore } from '@/store/mapStore'
import { useLiveStore } from '@/store/liveStore'
import { useLocationStore } from '@/store/locationStore'
import { useDataStore } from '@/store/dataStore'
import { useThemeStore } from '@/store/themeStore'
import { TILE_PROVIDERS, DEFAULT_PROVIDER } from '@/lib/mapConfig'
import { normalizePolylineCoords, splitPolylineAtPoint } from '@/lib/geo'
import { calculateBusEta } from '@/lib/eta'
import { fetchDrivingRoute } from '@/lib/roadRouting'
import { localName } from '@/lib/formatters'
import BusMarker from './BusMarker'

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

// Helper to create clean custom HTML markers with SVG per Section 5 Design Language
function createMarkerIcon(type, label = '', isDark = false) {
  const safeLabel = escapeHtml(label)
  const configs = {
    user: {
      html: `
        <div style="position:relative;display:flex;flex-direction:column;align-items:center;">
          <div style="position:relative;width:24px;height:24px;display:flex;align-items:center;justify-content:center;">
            <span style="position:absolute;inset:-4px;border-radius:50%;background:#0040FF;opacity:0.25;animation:ping 2s cubic-bezier(0,0,0.2,1) infinite;"></span>
            <div style="width:14px;height:14px;border-radius:50%;background:#0040FF;border:3px solid #FFFFFF;box-shadow:0 0 10px rgba(0,64,255,0.6);z-index:2;"></div>
          </div>
          <span style="margin-top:1px;background:${isDark ? '#0B1450' : '#050F45'};color:#FFFFFF;font-size:9.5px;font-weight:700;padding:0.5px 5px;border-radius:9999px;border:1px solid rgba(255,255,255,0.8);white-space:nowrap;box-shadow:0 1px 4px rgba(0,0,0,0.3);line-height:1.2;">
            You
          </span>
        </div>
      `,
      className: 'you-location-marker',
      iconSize: [30, 40],
      iconAnchor: [15, 12],
    },
    pinA: {
      html: `
        <div style="position:relative;display:flex;flex-direction:column;align-items:center;filter:drop-shadow(0 3px 6px rgba(0,32,165,0.35));">
          <svg width="28" height="36" viewBox="0 0 28 36" fill="none">
            <path d="M14 0C6.268 0 0 6.268 0 14C0 24.5 14 36 14 36C14 36 28 24.5 28 14C28 6.268 21.732 0 14 0Z" fill="#0040FF"/>
            <circle cx="14" cy="14" r="10" fill="#FFFFFF"/>
            <text x="14" y="18" font-family="'Outfit', sans-serif" font-weight="800" font-size="12" fill="#0040FF" text-anchor="middle">A</text>
          </svg>
        </div>
      `,
      className: 'pin-a-marker',
      iconSize: [28, 36],
      iconAnchor: [14, 36],
    },
    pinB: {
      html: `
        <div style="position:relative;display:flex;flex-direction:column;align-items:center;filter:drop-shadow(0 3px 6px rgba(0,19,110,0.35));">
          <svg width="28" height="36" viewBox="0 0 28 36" fill="none">
            <path d="M14 0C6.268 0 0 6.268 0 14C0 24.5 14 36 14 36C14 36 28 24.5 28 14C28 6.268 21.732 0 14 0Z" fill="#FFB400"/>
            <circle cx="14" cy="14" r="10" fill="#00136E"/>
            <text x="14" y="18" font-family="'Outfit', sans-serif" font-weight="800" font-size="12" fill="#FFB400" text-anchor="middle">B</text>
          </svg>
        </div>
      `,
      className: 'pin-b-marker',
      iconSize: [28, 36],
      iconAnchor: [14, 36],
    },
    transfer: {
      html: `
        <div style="width:24px;height:24px;border-radius:50%;background:#0040FF;border:2.5px solid #FFFFFF;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 8px rgba(0,32,165,0.4);color:#FFFFFF;">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <path d="m16 3 4 4-4 4"/><path d="M20 7H4"/><path d="m8 21-4-4 4-4"/><path d="M4 17h16"/>
          </svg>
        </div>
      `,
      className: 'transfer-marker',
      iconSize: [24, 24],
      iconAnchor: [12, 12],
    },
    stop: {
      html: `<div style="width:13px;height:13px;border-radius:50%;background:#FFFFFF;border:3px solid ${isDark ? '#4C7DFF' : '#0040FF'};box-shadow:0 1px 4px rgba(5,15,69,0.25);"></div>`,
      className: 'stop-marker',
      iconSize: [13, 13],
      iconAnchor: [6.5, 6.5],
    },
    nextStop: {
      html: `
        <div style="position:relative;display:flex;flex-direction:column;align-items:center;">
          <div style="position:relative;width:22px;height:22px;display:flex;align-items:center;justify-content:center;">
            <span style="position:absolute;inset:-4px;border-radius:50%;background:#FFB400;opacity:0.35;"></span>
            <div style="width:18px;height:18px;border-radius:50%;background:#FFB400;border:3px solid #00136E;box-shadow:0 2px 8px rgba(0,19,110,0.4);z-index:2;"></div>
          </div>
          ${safeLabel ? `<span style="margin-top:2px;background:#00136E;color:#FFB400;font-size:10px;font-weight:800;padding:1.5px 7px;border-radius:9999px;border:1.5px solid #FFB400;white-space:nowrap;box-shadow:0 2px 6px rgba(0,0,0,0.35);line-height:1.25;">${safeLabel}</span>` : ''}
        </div>
      `,
      className: 'next-stop-marker',
      iconSize: [120, 42],
      iconAnchor: [60, 11],
    },
    terminalStop: {
      html: `
        <div style="filter:drop-shadow(0 2px 4px rgba(0,0,0,0.3));">
          <svg width="22" height="28" viewBox="0 0 28 36" fill="none">
            <path d="M14 0C6.268 0 0 6.268 0 14C0 24.5 14 36 14 36C14 36 28 24.5 28 14C28 6.268 21.732 0 14 0Z" fill="#FFB400"/>
            <circle cx="14" cy="14" r="5" fill="#00136E"/>
          </svg>
        </div>
      `,
      className: 'terminal-stop-marker',
      iconSize: [22, 28],
      iconAnchor: [11, 28],
    },
    walkBadge: {
      html: `
        <div style="background:${isDark ? '#0B1450' : '#00136E'};color:#FFFFFF;font-size:10px;font-weight:700;padding:2px 8px;border-radius:9999px;white-space:nowrap;box-shadow:0 2px 6px rgba(0,0,0,0.4);border:1.5px solid ${isDark ? '#4C7DFF' : '#FFFFFF'};display:inline-flex;align-items:center;gap:3px;pointer-events:none;">
          <span>${safeLabel || 'Walk'}</span>
        </div>
      `,
      className: 'walk-midpoint-badge',
      iconSize: [75, 20],
      iconAnchor: [37.5, 10],
    },
  }

  const c = configs[type] || configs.stop
  return L.divIcon({
    html: c.html,
    className: c.className,
    iconSize: c.iconSize,
    iconAnchor: c.iconAnchor,
  })
}

function MapController({ onEmptyMapClick }) {
  const map = useMap()
  const { bounds, center, zoom } = useMapStore()

  useMapEvents({
    click: () => {
      if (onEmptyMapClick) onEmptyMapClick()
    },
  })

  useEffect(() => {
    if (bounds && Array.isArray(bounds) && bounds.length >= 2) {
      const valid = bounds.filter(
        (b) =>
          Array.isArray(b) &&
          b.length === 2 &&
          !Number.isNaN(Number(b[0])) &&
          !Number.isNaN(Number(b[1])) &&
          Number.isFinite(Number(b[0])) &&
          Number.isFinite(Number(b[1]))
      )
      if (valid.length >= 2) {
        try {
          map.fitBounds(valid, { padding: [40, 40], maxZoom: 16, animate: true })
        } catch (e) {
          console.warn('Map fitBounds error:', e)
        }
      }
    }
  }, [bounds, map])

  useEffect(() => {
    if (center && Array.isArray(center) && center.length === 2) {
      const lat = Number(center[0])
      const lng = Number(center[1])
      if (
        !Number.isNaN(lat) &&
        !Number.isNaN(lng) &&
        Number.isFinite(lat) &&
        Number.isFinite(lng)
      ) {
        try {
          map.setView([lat, lng], zoom || 14, { animate: true })
        } catch (e) {
          console.warn('Map setView error:', e)
        }
      }
    }
  }, [center, zoom, map])

  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        map.invalidateSize()
      } catch (e) {
        // Ignored
      }
    }, 150)
    return () => clearTimeout(timer)
  }, [map])

  return null
}

function TileLayerWithFallback() {
  const [providerIndex, setProviderIndex] = useState(0)
  const errorTimestampsRef = useRef([])
  const provider = TILE_PROVIDERS[providerIndex] || DEFAULT_PROVIDER

  const eventHandlers = useMemo(
    () => ({
      tileerror: () => {
        const now = Date.now()
        errorTimestampsRef.current = errorTimestampsRef.current.filter((t) => now - t <= 10000)
        errorTimestampsRef.current.push(now)

        if (errorTimestampsRef.current.length >= 5) {
          errorTimestampsRef.current = []
          if (providerIndex < TILE_PROVIDERS.length - 1) {
            console.warn(
              `Tile provider ${provider.name} encountered 5 errors in 10s. Silently falling back to ${TILE_PROVIDERS[providerIndex + 1].name}`
            )
            setProviderIndex((prev) => prev + 1)
          }
        }
      },
    }),
    [providerIndex, provider.name]
  )

  return (
    <TileLayer
      key={provider.id}
      url={provider.url}
      attribution={provider.attribution}
      maxZoom={provider.maxZoom || 19}
      keepBuffer={6}
      updateWhenIdle={true}
      updateWhenZooming={false}
      crossOrigin="anonymous"
      eventHandlers={eventHandlers}
    />
  )
}

export default function MapView({ showUserBusLink = true, allowTripHighlight = true, routeIdFilter = null }) {
  const { t, i18n } = useTranslation()
  const {
    polyline,
    routeColor,
    isApproximateRoute,
    journeyLegs,
    markers,
    circle,
    showCoveredPath,
    toggleCoveredPath,
    fitBounds,
  } = useMapStore()
  const { trips, selectedTripId, setSelectedTripId, positionsByTrip, speedsByTrip } = useLiveStore()
  const { routes, routeStops, stops } = useDataStore()
  const { position: userPos, accuracy } = useLocationStore()
  const { resolvedTheme } = useThemeStore()
  const isDarkOrBlue = resolvedTheme === 'dark' || resolvedTheme === 'blue'
  const isDark = resolvedTheme === 'dark'

  const lastMarkerTapRef = useRef(0)
  const lastFittedTripRef = useRef(null)
  const [osrmHighlightCache, setOsrmHighlightCache] = useState({})

  const parsedLat = parseFloat(import.meta.env.VITE_DEFAULT_LAT)
  const parsedLng = parseFloat(import.meta.env.VITE_DEFAULT_LNG)
  const defaultLat = !Number.isNaN(parsedLat) && Number.isFinite(parsedLat) ? parsedLat : 15.3647
  const defaultLng = !Number.isNaN(parsedLng) && Number.isFinite(parsedLng) ? parsedLng : 75.1240

  const casingColor = isDarkOrBlue ? (isDark ? '#0A0B10' : '#050B2E') : '#FFFFFF'
  const activeRouteColor = isDarkOrBlue ? '#4C7DFF' : (routeColor || '#0040FF')
  const walkLegColor = isDarkOrBlue ? '#FFFFFF' : '#00136E'

  const visibleTrips = useMemo(() => {
    const valid = trips.filter(
      (t) =>
        t?.position &&
        Number.isFinite(Number(t.position.lat)) &&
        Number.isFinite(Number(t.position.lng))
    )
    if (routeIdFilter) {
      return valid.filter((t) => t.route_id === routeIdFilter)
    }
    return valid
  }, [trips, routeIdFilter])

  const selectedTrip = useMemo(() => {
    if (!allowTripHighlight || !selectedTripId) return null
    return visibleTrips.find((t) => t.id === selectedTripId) || null
  }, [allowTripHighlight, selectedTripId, visibleTrips])

  const selectedBusPos =
    selectedTrip?.position?.lat != null &&
    selectedTrip?.position?.lng != null &&
    Number.isFinite(Number(selectedTrip.position.lat)) &&
    Number.isFinite(Number(selectedTrip.position.lng))
      ? { lat: Number(selectedTrip.position.lat), lng: Number(selectedTrip.position.lng) }
      : null

  // Compute highlighted route split (covered vs remaining) + stops + next stop
  const highlightData = useMemo(() => {
    if (!selectedTrip || !selectedBusPos) return null

    const routeObj =
      routes.find((r) => r.id === selectedTrip.route_id) ||
      selectedTrip.route ||
      null

    const rStops = routeStops
      .filter((rs) => rs.route_id === selectedTrip.route_id)
      .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
      .map((rs) => ({
        ...rs,
        stop: stops.find((s) => s.id === rs.stop_id) || null,
      }))
      .filter((rs) => rs.stop && Number.isFinite(Number(rs.stop.lat)) && Number.isFinite(Number(rs.stop.lng)))

    const savedCoords = normalizePolylineCoords(routeObj?.geometry)
    const cachedCoords = normalizePolylineCoords(osrmHighlightCache[selectedTrip.route_id])
    const stopCoords = rStops.map((rs) => [Number(rs.stop.lat), Number(rs.stop.lng)])

    const activeGeom =
      savedCoords.length >= 2
        ? savedCoords
        : cachedCoords.length >= 2
          ? cachedCoords
          : stopCoords

    const isApprox = savedCoords.length < 2 && cachedCoords.length < 2

    if (activeGeom.length < 2) return null

    const split = splitPolylineAtPoint(activeGeom, selectedBusPos, selectedTrip.direction || 0)

    const etaInfo = calculateBusEta({
      busPosition: selectedTrip.position,
      routeStops: rStops,
      direction: selectedTrip.direction || 0,
      positionHistory: positionsByTrip[selectedTrip.id] || [],
      speedHistory: speedsByTrip[selectedTrip.id] || [],
      routeGeometry: activeGeom,
      status: selectedTrip.status,
    })

    const nextStopId = etaInfo?.nextStop?.stop?.id || etaInfo?.nextStop?.stop_id || null

    return {
      routeObj,
      fullCoords: activeGeom,
      coveredPath: split.coveredPath,
      remainingPath: split.remainingPath,
      stops: rStops,
      nextStopId,
      isApproximate: isApprox,
      color: routeObj?.color || '#0040FF',
    }
  }, [selectedTrip, selectedBusPos, routes, routeStops, stops, osrmHighlightCache, positionsByTrip, speedsByTrip])

  // Fetch OSRM driving route fallback ONLY if route.geometry isn't cached in DB
  useEffect(() => {
    if (!selectedTrip?.route_id || !highlightData?.isApproximate) return
    if (osrmHighlightCache[selectedTrip.route_id]) return
    if (!highlightData.stops || highlightData.stops.length < 2) return

    let cancelled = false
    const waypoints = highlightData.stops.map((rs) => ({
      lat: Number(rs.stop.lat),
      lng: Number(rs.stop.lng),
    }))
    fetchDrivingRoute(waypoints).then((res) => {
      if (!cancelled && res?.polyline?.length >= 2 && !res.isApproximate) {
        setOsrmHighlightCache((prev) => ({
          ...prev,
          [selectedTrip.route_id]: res.polyline,
        }))
      }
    })
    return () => {
      cancelled = true
    }
  }, [selectedTrip?.route_id, highlightData?.isApproximate, highlightData?.stops, osrmHighlightCache])

  // Fit bounds ONCE when a new bus highlight is selected (not on every live GPS tick!)
  useEffect(() => {
    if (!selectedTripId) {
      lastFittedTripRef.current = null
      return
    }
    if (
      highlightData?.fullCoords?.length >= 2 &&
      lastFittedTripRef.current !== selectedTripId
    ) {
      lastFittedTripRef.current = selectedTripId
      if (typeof fitBounds === 'function') {
        fitBounds(highlightData.fullCoords)
      }
    }
  }, [selectedTripId, highlightData?.fullCoords, fitBounds])

  const handleEmptyMapClick = () => {
    if (Date.now() - lastMarkerTapRef.current < 200) return
    if (allowTripHighlight && selectedTripId) {
      setSelectedTripId(null)
    }
  }

  const handleBusMarkerClick = (trip) => {
    lastMarkerTapRef.current = Date.now()
    setSelectedTripId(trip.id)
  }

  const isValidUserPos =
    userPos &&
    !Number.isNaN(Number(userPos.lat)) &&
    !Number.isNaN(Number(userPos.lng)) &&
    Number.isFinite(Number(userPos.lat)) &&
    Number.isFinite(Number(userPos.lng))

  const uLat = isValidUserPos ? Number(userPos.lat) : null
  const uLng = isValidUserPos ? Number(userPos.lng) : null

  // Calculate nearest bus to user
  let nearestTripId = null
  if (isValidUserPos && visibleTrips.length > 0) {
    let minDist = Infinity
    for (const t of visibleTrips) {
      if (t?.position?.lat != null && t?.position?.lng != null) {
        const d = Math.hypot(Number(t.position.lat) - uLat, Number(t.position.lng) - uLng)
        if (d < minDist) {
          minDist = d
          nearestTripId = t.id
        }
      }
    }
  }

  const hasAnyApproximate =
    (!highlightData && (isApproximateRoute || (journeyLegs && journeyLegs.some((l) => l.isApproximate)))) ||
    Boolean(highlightData?.isApproximate)

  return (
    <div className="absolute inset-0 w-full h-full z-0 overflow-hidden">
      <MapContainer
        center={[defaultLat, defaultLng]}
        zoom={13}
        zoomControl={false}
        className="w-full h-full"
        zoomAnimation={true}
        markerZoomAnimation={true}
        fadeAnimation={true}
      >
        <TileLayerWithFallback />
        <MapController onEmptyMapClick={handleEmptyMapClick} />

        {/* Highlighted Live Bus Route Split (Covered behind vs Remaining ahead) */}
        {highlightData && (
          <>
            {/* Covered part behind the bus (grey @ 25% opacity, default OFF) */}
            {showCoveredPath && highlightData.coveredPath.length > 1 && (
              <Polyline
                positions={highlightData.coveredPath}
                pathOptions={{
                  color: '#94A3B8',
                  weight: 5,
                  opacity: 0.25,
                  lineCap: 'round',
                  lineJoin: 'round',
                }}
              />
            )}

            {/* Remaining part ahead of the bus (bold solid brand blue + amber dash accent) */}
            {highlightData.remainingPath.length > 1 && (
              <>
                <Polyline
                  positions={highlightData.remainingPath}
                  pathOptions={{
                    color: casingColor,
                    weight: 10,
                    opacity: 0.95,
                    lineCap: 'round',
                    lineJoin: 'round',
                  }}
                />
                <Polyline
                  positions={highlightData.remainingPath}
                  pathOptions={{
                    color: isDarkOrBlue ? '#4C7DFF' : '#0040FF',
                    weight: 6.5,
                    opacity: 1,
                    lineCap: 'round',
                    lineJoin: 'round',
                  }}
                />
                <Polyline
                  positions={highlightData.remainingPath}
                  pathOptions={{
                    color: '#FFB400',
                    weight: 2,
                    dashArray: '6, 10',
                    opacity: 0.95,
                    lineCap: 'round',
                    lineJoin: 'round',
                  }}
                />
              </>
            )}

            {/* Route Stops along highlighted line (next stop gets larger marker + label) */}
            {highlightData.stops.map((rs, idx) => {
              const isNext = rs.stop.id === highlightData.nextStopId
              const isFirst = idx === 0
              const isLast = idx === highlightData.stops.length - 1
              const iconType = isNext ? 'nextStop' : isFirst ? 'pinA' : isLast ? 'pinB' : 'stop'
              const stopLabel = isNext ? localName(rs.stop, i18n.language) : rs.stop.name_en
              return (
                <Marker
                  key={`hl-stop-${rs.stop.id}`}
                  position={[Number(rs.stop.lat), Number(rs.stop.lng)]}
                  icon={createMarkerIcon(iconType, stopLabel, isDark)}
                  zIndexOffset={isNext ? 550 : 320}
                />
              )
            })}
          </>
        )}

        {/* 1. Single Route Polyline (when no live bus highlight overrides it) */}
        {!highlightData && polyline && polyline.length > 1 && (
          isApproximateRoute ? (
            <Polyline
              positions={polyline}
              pathOptions={{
                color: activeRouteColor,
                weight: 4,
                dashArray: '8, 8',
                opacity: 0.9,
              }}
            />
          ) : (
            <>
              <Polyline
                positions={polyline}
                pathOptions={{
                  color: casingColor,
                  weight: 9,
                  opacity: 0.98,
                  lineCap: 'round',
                  lineJoin: 'round',
                }}
              />
              <Polyline
                positions={polyline}
                pathOptions={{
                  color: activeRouteColor,
                  weight: 6,
                  opacity: 1,
                  lineCap: 'round',
                  lineJoin: 'round',
                }}
              />
              <Polyline
                positions={polyline}
                pathOptions={{
                  color: '#FFFFFF',
                  weight: 1.5,
                  dashArray: '5, 8',
                  opacity: 0.9,
                  lineCap: 'round',
                  lineJoin: 'round',
                }}
              />
            </>
          )
        )}

        {/* 2. Multi-leg Journey (Walking legs + Bus legs) */}
        {journeyLegs && journeyLegs.length > 0 && (
          journeyLegs.map((leg, lIdx) => {
            if (!leg.polyline || leg.polyline.length < 2) return null

            if (leg.type === 'walk') {
              return (
                <div key={`walk-${lIdx}`}>
                  <Polyline
                    positions={leg.polyline}
                    pathOptions={{
                      color: walkLegColor,
                      weight: 4,
                      dashArray: '2, 8',
                      lineCap: 'round',
                      opacity: 0.9,
                    }}
                  />
                  {leg.midpoint && (
                    <Marker
                      position={leg.midpoint}
                      icon={createMarkerIcon('walkBadge', `${leg.walkMinutes || 1} min walk`, isDark)}
                      zIndexOffset={400}
                    />
                  )}
                </div>
              )
            }

            return leg.isApproximate ? (
              <Polyline
                key={`bus-${lIdx}`}
                positions={leg.polyline}
                pathOptions={{
                  color: leg.color || activeRouteColor,
                  weight: 4,
                  dashArray: '8, 8',
                  opacity: 0.9,
                }}
              />
            ) : (
              <div key={`bus-${lIdx}`}>
                <Polyline
                  positions={leg.polyline}
                  pathOptions={{
                    color: casingColor,
                    weight: 9,
                    opacity: 0.98,
                    lineCap: 'round',
                    lineJoin: 'round',
                  }}
                />
                <Polyline
                  positions={leg.polyline}
                  pathOptions={{
                    color: leg.color || activeRouteColor,
                    weight: 6,
                    opacity: 1,
                    lineCap: 'round',
                    lineJoin: 'round',
                  }}
                />
                <Polyline
                  positions={leg.polyline}
                  pathOptions={{
                    color: '#FFFFFF',
                    weight: 1.5,
                    dashArray: '5, 8',
                    opacity: 0.9,
                    lineCap: 'round',
                    lineJoin: 'round',
                  }}
                />
              </div>
            )
          })
        )}

        {/* Radius Circle (Nearby) */}
        {circle &&
          !Number.isNaN(Number(circle.lat)) &&
          !Number.isNaN(Number(circle.lng)) &&
          Number.isFinite(Number(circle.lat)) &&
          Number.isFinite(Number(circle.lng)) &&
          Number(circle.radiusM) > 0 && (
            <Circle
              center={[Number(circle.lat), Number(circle.lng)]}
              radius={Number(circle.radiusM)}
              pathOptions={{
                color: '#0040FF',
                fillColor: '#0040FF',
                fillOpacity: 0.12,
                weight: 2,
                dashArray: '4, 4',
              }}
            />
          )}

        {/* User Location Pulsing Dot + Accuracy Circle */}
        {isValidUserPos && (
          <>
            <Circle
              center={[uLat, uLng]}
              radius={Math.min(Number(accuracy) || 30, 250)}
              pathOptions={{
                color: '#0040FF',
                fillColor: '#0040FF',
                fillOpacity: 0.12,
                weight: 1.5,
                dashArray: '3, 3',
              }}
            />
            <Marker
              position={[uLat, uLng]}
              icon={createMarkerIcon('user', '', isDark)}
              zIndexOffset={500}
            />
          </>
        )}

        {/* Dashed Amber Line Between You and Selected Bus on Live */}
        {showUserBusLink && isValidUserPos && selectedBusPos && (
          <Polyline
            positions={[
              [uLat, uLng],
              [selectedBusPos.lat, selectedBusPos.lng],
            ]}
            pathOptions={{
              color: '#FFB400',
              weight: 2.5,
              dashArray: '6, 6',
              opacity: 0.9,
            }}
          />
        )}

        {/* Custom Stop Markers (hidden when replaced by highlighted bus stops) */}
        {!highlightData &&
          markers
            .filter(
              (m) =>
                m &&
                !Number.isNaN(Number(m.lat)) &&
                !Number.isNaN(Number(m.lng)) &&
                Number.isFinite(Number(m.lat)) &&
                Number.isFinite(Number(m.lng))
            )
            .map((m, idx) => (
              <Marker
                key={m.id || idx}
                position={[Number(m.lat), Number(m.lng)]}
                icon={createMarkerIcon(m.type || 'stop', m.label, isDark)}
                zIndexOffset={300}
              />
            ))}

        {/* Live Buses */}
        {visibleTrips.map((trip) => (
          <BusMarker
            key={trip.id}
            trip={trip}
            isSelected={selectedTripId === trip.id}
            isNearest={trip.id === nearestTripId}
            isDimmed={Boolean(allowTripHighlight && selectedTripId && selectedTripId !== trip.id)}
            onClick={handleBusMarkerClick}
          />
        ))}
      </MapContainer>

      {/* Soft overlay on basemap (only in light mode) */}
      {!isDarkOrBlue && <div className="absolute inset-0 bg-white/5 pointer-events-none z-[400]" />}

      {/* Highlighted Route Controls (Show covered path toggle + Close highlight) */}
      {highlightData && (
        <div
          className="absolute top-3 left-3 z-[450] flex items-center gap-1.5 pointer-events-auto"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              toggleCoveredPath()
            }}
            className={`px-2.5 py-1.5 rounded-pill border text-[11px] font-bold shadow-soft flex items-center gap-1.5 transition cursor-pointer ${
              showCoveredPath
                ? 'bg-cobalt-500 text-white border-cobalt-500'
                : 'bg-surface/95 text-text border-line hover:border-brand'
            }`}
          >
            {showCoveredPath ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5 text-muted" />}
            <span>{t('live.show_covered_path', 'Show covered path')}</span>
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              setSelectedTripId(null)
            }}
            aria-label={t('live.clear_highlight', 'Clear route highlight')}
            title={t('live.clear_highlight', 'Clear route highlight')}
            className="w-7 h-7 rounded-full bg-surface/95 border border-line text-text hover:text-danger shadow-soft flex items-center justify-center transition cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Approximate Path Chip */}
      {hasAnyApproximate && (
        <div className="absolute bottom-2 left-2 z-[450] bg-surface/95 backdrop-blur-md px-3 py-1 rounded-pill border border-line text-[10px] font-bold text-muted shadow-xs pointer-events-none flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
          <span>{t('live.approximate_path', 'Approximate path')}</span>
        </div>
      )}
    </div>
  )
}
