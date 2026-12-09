import { Marker } from 'react-leaflet'
import L from 'leaflet'

/**
 * Creates custom HTML marker for a moving bus:
 * Rounded cobalt square with white bus-front icon, amber destination board,
 * route number pill under it, and "Off route" chip when deviated.
 */
function createBusDivIcon(trip, isSelected, isNearest = false, isDimmed = false, isOffRoute = false) {
  const code = trip.route?.code || trip.route?.route_number || 'BUS'
  const heading = Number.isFinite(Number(trip.position?.heading)) ? Number(trip.position.heading) : 0

  const now = Date.now()
  const updatedAt = trip.position?.updated_at ? new Date(trip.position.updated_at).getTime() : now
  const ageSeconds = Math.floor((now - updatedAt) / 1000)
  const isStale = ageSeconds > 60

  const mainColor =
    trip.status === 'breakdown'
      ? '#C92A2A'
      : isOffRoute || trip.status === 'diversion'
        ? '#D97706'
        : isStale
          ? '#5B6591'
          : '#0040FF'

  const ringColor = isSelected ? '#FFB400' : isNearest ? '#FFB400' : 'transparent'
  const ringStyle = isSelected || isNearest
    ? `box-shadow: 0 0 0 3px ${ringColor}, 0 4px 12px rgba(0,32,165,0.3);`
    : 'box-shadow: 0 3px 10px rgba(0,19,110,0.25);'

  const opacityStyle = isDimmed ? 'opacity: 0.38; transform: scale(0.92);' : 'opacity: 1;'

  const offRouteChip = isOffRoute
    ? `<div style="margin-top:2px;background:#78350F;color:#FEF3C7;font-size:8.5px;font-weight:800;padding:1px 5px;border-radius:9999px;border:1px solid #F59E0B;white-space:nowrap;box-shadow:0 1px 3px rgba(0,0,0,0.35);line-height:1.15;">Off route</div>`
    : ''

  const html = `
    <div style="position:relative;display:flex;flex-direction:column;align-items:center;cursor:pointer;transition:opacity 0.2s ease, transform 0.2s ease;${opacityStyle}">
      <div style="transform: rotate(${heading}deg); transition: transform 0.4s ease;">
        <div style="width:30px;height:30px;background:${mainColor};border-radius:9px;border:2px solid #FFFFFF;display:flex;flex-direction:column;align-items:center;justify-content:center;position:relative;${ringStyle}">
          <div style="position:absolute;top:2px;width:14px;height:3px;background:#FFB400;border-radius:1px;"></div>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="margin-top:2px;">
            <rect x="4" y="3" width="16" height="16" rx="3"/>
            <path d="M4 11h16"/>
            <path d="M8 7h.01"/>
            <path d="M16 7h.01"/>
            <circle cx="8" cy="15" r="1.5" fill="#FFFFFF"/>
            <circle cx="16" cy="15" r="1.5" fill="#FFFFFF"/>
            <path d="M6 19v2"/>
            <path d="M18 19v2"/>
          </svg>
        </div>
      </div>
      <div style="margin-top:2px;background:#00136E;color:#FFB400;font-family:'DotGothic16',monospace;font-size:9.5px;font-weight:bold;padding:1px 5px;border-radius:9999px;border:1px solid rgba(255,180,0,0.4);white-space:nowrap;box-shadow:0 1px 3px rgba(0,0,0,0.3);line-height:1.2;">
        ${code}
      </div>
      ${offRouteChip}
    </div>
  `

  return L.divIcon({
    html,
    className: 'bus-live-marker',
    iconSize: [54, isOffRoute ? 64 : 48],
    iconAnchor: [27, 20],
  })
}

export default function BusMarker({
  trip,
  snappedPosition = null,
  isSelected,
  isNearest = false,
  isDimmed = false,
  isOffRoute = false,
  onClick,
}) {
  const rawLat = Number(trip?.position?.lat)
  const rawLng = Number(trip?.position?.lng)
  const snapLat = !isOffRoute && Array.isArray(snappedPosition) ? Number(snappedPosition[0]) : Number(snappedPosition?.lat)
  const snapLng = !isOffRoute && Array.isArray(snappedPosition) ? Number(snappedPosition[1]) : Number(snappedPosition?.lng)

  const lat = !isOffRoute && Number.isFinite(snapLat) ? snapLat : rawLat
  const lng = !isOffRoute && Number.isFinite(snapLng) ? snapLng : rawLng
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null

  const icon = createBusDivIcon(trip, isSelected, isNearest, isDimmed, isOffRoute)

  return (
    <Marker
      position={[lat, lng]}
      icon={icon}
      zIndexOffset={isSelected ? 700 : 600}
      eventHandlers={{
        click: (e) => {
          if (e?.originalEvent) {
            L.DomEvent.stopPropagation(e.originalEvent)
          }
          if (onClick) onClick(trip)
        },
      }}
    />
  )
}
