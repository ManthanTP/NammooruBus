import { useEffect, useId, useRef, useState } from 'react'

/**
 * Shared Nammooru City Bus SVG Group (side view, brand blue & white with amber stripe).
 * Coordinates span approx x: 10..172, y: 5..82 inside the bus local space (scale=1 -> ~162x77).
 */
function CityBusSvg({
  routeBadge = '12',
  bodyGradId,
  beamGradId,
  wheelRearRef,
  wheelFrontRef,
  variant = 'curved',
}) {
  return (
    <g>
      {/* Soft asphalt shadow under bus */}
      <ellipse cx="88" cy="79" rx="76" ry="5.5" fill="#00051F" opacity="0.65" />

      {/* Warm headlight cone */}
      <polygon points="168,54 228,45 228,72 168,65" fill={`url(#${beamGradId})`} />

      {/* Bus outer shell (brand blue + crisp white window cabin outline) */}
      <path
        d="M12,18 Q12,10 22,10 L150,10 Q162,10 166,22 L171,44 L171,66 Q171,71 165,71 L16,71 Q10,71 10,65 Z"
        fill={`url(#${bodyGradId})`}
        stroke={variant === 'flat' ? '#FFFFFF' : '#8FB0FF'}
        strokeWidth={variant === 'flat' ? '2.2' : '1.5'}
      />

      {/* Crisp white upper cabin highlight bar for flat hero readability */}
      {variant === 'flat' && (
        <rect x="14" y="13" width="144" height="3.2" rx="1.6" fill="#FFFFFF" opacity="0.88" />
      )}

      {/* Roof AC / LED unit */}
      <rect x="44" y="5" width="52" height="5" rx="2.5" fill="#00136E" stroke="#8FB0FF" strokeWidth="1" />

      {/* Amber signature lower beltline stripe */}
      <rect x="11" y="52" width="159" height="6.5" fill="#FFB400" />

      {/* Passenger windows row */}
      <rect x="20" y="21" width="24" height="22" rx="4" fill="#FFFFFF" opacity="0.95" />
      <rect x="48" y="21" width="24" height="22" rx="4" fill="#FFFFFF" opacity="0.95" />
      <rect x="76" y="21" width="24" height="22" rx="4" fill="#FFFFFF" opacity="0.95" />
      <rect x="104" y="21" width="24" height="22" rx="4" fill="#FFFFFF" opacity="0.95" />

      {/* Front windshield + Driver cab */}
      <path d="M133,21 L156,21 L163,43 L133,43 Z" fill="#FFFFFF" opacity="0.97" />

      {/* Amber LED Route Board above windshield */}
      <rect x="128" y="12" width="29" height="8" rx="2.2" fill="#00136E" />
      <text
        x="142.5"
        y="18.1"
        textAnchor="middle"
        fontSize={String(routeBadge).length <= 2 ? '6.6' : '5.4'}
        fontWeight="800"
        fontFamily="monospace"
        fill="#FFB400"
      >
        {routeBadge}
      </text>

      {/* Subtle branding badge */}
      <text
        x="72"
        y="49.5"
        textAnchor="middle"
        fontSize="6"
        fontWeight="700"
        fontFamily="sans-serif"
        fill="#FFFFFF"
        opacity="0.92"
        letterSpacing="0.5"
      >
        NAMMOORU
      </text>

      {/* Headlight & Tail-light */}
      <rect x="167" y="53" width="4.5" height="6" rx="1.5" fill="#FFE082" />
      <rect x="10" y="54" width="3" height="6" rx="1" fill="#FF5252" />

      {/* Wheel wells */}
      <circle cx="42" cy="71" r="12.5" fill="#020829" />
      <circle cx="132" cy="71" r="12.5" fill="#020829" />

      {/* Rear Wheel (rotates) */}
      <g ref={wheelRearRef}>
        <circle cx="42" cy="71" r="10.2" fill="#18224A" stroke="#8FB0FF" strokeWidth="1.6" />
        <circle cx="42" cy="71" r="4.5" fill="#FFB400" />
        <line x1="42" y1="62" x2="42" y2="80" stroke="#8FB0FF" strokeWidth="1.2" opacity="0.7" />
        <line x1="33" y1="71" x2="51" y2="71" stroke="#8FB0FF" strokeWidth="1.2" opacity="0.7" />
      </g>

      {/* Front Wheel (rotates) */}
      <g ref={wheelFrontRef}>
        <circle cx="132" cy="71" r="10.2" fill="#18224A" stroke="#8FB0FF" strokeWidth="1.6" />
        <circle cx="132" cy="71" r="4.5" fill="#FFB400" />
        <line x1="132" y1="62" x2="132" y2="80" stroke="#8FB0FF" strokeWidth="1.2" opacity="0.7" />
        <line x1="123" y1="71" x2="141" y2="71" stroke="#8FB0FF" strokeWidth="1.2" opacity="0.7" />
      </g>
    </g>
  )
}

/**
 * RoadStrip — Shared dark-navy road + animated Nammooru bus SVG scene.
 * - `variant="flat"`: Compact flat city asphalt strip (for Home/Explore hero banner)
 *   with subtle skyline blocks + bus-stop sign behind the road, route badge 12 bus,
 *   ~12s per left-to-right pass, transform-only animations, pauses when hidden/offscreen,
 *   and reduced-motion parked bus on the right side.
 * - `variant="curved"`: Full-width gently arched highway for LandingRoadScene
 *   with scroll-reactive forward acceleration and background vehicle.
 */
export default function RoadStrip({
  variant = 'flat',
  height = 32,
  speed = 12,
  showBus = true,
  routeBadge = '12',
  showSkyline = false,
  showBgVehicle = false,
  boostOnScroll = false,
  className = '',
}) {
  const uid = useId().replace(/:/g, '')
  const roadGradId = `nbRoadAsphalt-${uid}`
  const bodyGradId = `nbBusBody-${uid}`
  const beamGradId = `nbHeadlightBeam-${uid}`

  const containerRef = useRef(null)
  const busGroupRef = useRef(null)
  const bgCar1Ref = useRef(null)
  const wheelFrontRef = useRef(null)
  const wheelRearRef = useRef(null)
  const dashLineRef = useRef(null)

  const [containerWidth, setContainerWidth] = useState(360)
  const [reducedMotion, setReducedMotion] = useState(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return false
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  })

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const onChange = (e) => setReducedMotion(Boolean(e.matches))
    if (mq.addEventListener) mq.addEventListener('change', onChange)
    else mq.addListener(onChange)
    return () => {
      if (mq.removeEventListener) mq.removeEventListener('change', onChange)
      else mq.removeListener(onChange)
    }
  }, [])

  useEffect(() => {
    if (variant !== 'flat') return undefined
    const el = containerRef.current
    if (!el) return undefined
    const updateWidth = () => {
      const w = Math.round(el.clientWidth || 360)
      if (w >= 200) setContainerWidth(w)
    }
    updateWidth()
    if (typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(updateWidth)
    ro.observe(el)
    return () => ro.disconnect()
  }, [variant])

  const vbWidth = variant === 'curved' ? 1440 : Math.max(280, containerWidth)
  const asphaltH = Number.isFinite(Number(height)) ? Number(height) : 32
  const flatSvgH = asphaltH + 14 // 14px headroom for low skyline & bus roof without touching text
  const flatBusScale = 0.34
  const flatBusW = 180 * flatBusScale // ~61px

  useEffect(() => {
    const el = containerRef.current
    if (!el || typeof window === 'undefined') return undefined

    const parkReduced = () => {
      if (busGroupRef.current) {
        if (variant === 'curved') {
          busGroupRef.current.setAttribute('transform', 'translate(1060, -3.5)')
        } else {
          const rightX = Math.max(24, vbWidth - flatBusW - 22)
          busGroupRef.current.setAttribute(
            'transform',
            `translate(${rightX.toFixed(1)}, 9.5) scale(${flatBusScale})`
          )
        }
      }
      if (wheelFrontRef.current) wheelFrontRef.current.setAttribute('transform', 'rotate(0 132 71)')
      if (wheelRearRef.current) wheelRearRef.current.setAttribute('transform', 'rotate(0 42 71)')
      if (dashLineRef.current) {
        if (variant === 'curved') {
          dashLineRef.current.setAttribute('stroke-dashoffset', '0')
        } else {
          dashLineRef.current.setAttribute('transform', 'translate(0, 0)')
        }
      }
    }

    if (reducedMotion) {
      parkReduced()
      return undefined
    }

    let rafId = null
    let lastTime = null
    let isVisible = true
    let isDocumentVisible = !document.hidden

    let busX = variant === 'curved' ? 220 : Math.min(80, vbWidth * 0.15)
    let bgX = 960
    let wheelAngle = 0
    let dashOffset = 0
    let lastScrollY = window.scrollY || 0
    let scrollBoost = 0

    const updateTransforms = (timeMs) => {
      const busEl = busGroupRef.current
      if (busEl) {
        if (variant === 'curved') {
          const bounce = Math.sin(timeMs * 0.008) * 1.15
          const progress = Math.max(0, Math.min(1, busX / 1440))
          const curveY = -Math.sin(progress * Math.PI) * 5.5
          busEl.setAttribute('transform', `translate(${busX.toFixed(2)}, ${(curveY + bounce).toFixed(2)})`)
        } else {
          const bounce = Math.sin(timeMs * 0.007) * 0.45
          busEl.setAttribute(
            'transform',
            `translate(${busX.toFixed(2)}, ${(9.5 + bounce).toFixed(2)}) scale(${flatBusScale})`
          )
        }
      }

      if (variant === 'curved' && bgCar1Ref.current) {
        const progressBg = Math.max(0, Math.min(1, bgX / 1440))
        const curveBgY = -Math.sin(progressBg * Math.PI) * 3.5
        bgCar1Ref.current.setAttribute('transform', `translate(${bgX.toFixed(2)}, ${curveBgY.toFixed(2)})`)
      }

      if (wheelFrontRef.current) {
        wheelFrontRef.current.setAttribute('transform', `rotate(${wheelAngle.toFixed(1)} 132 71)`)
      }
      if (wheelRearRef.current) {
        wheelRearRef.current.setAttribute('transform', `rotate(${wheelAngle.toFixed(1)} 42 71)`)
      }
      if (dashLineRef.current) {
        if (variant === 'curved') {
          dashLineRef.current.setAttribute('stroke-dashoffset', (-dashOffset).toFixed(2))
        } else {
          dashLineRef.current.setAttribute('transform', `translate(${(-dashOffset).toFixed(2)}, 0)`)
        }
      }
    }

    const tick = (now) => {
      if (!isVisible || !isDocumentVisible) {
        lastTime = null
        rafId = null
        return
      }
      if (lastTime === null) lastTime = now
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000))
      lastTime = now

      if (boostOnScroll) {
        scrollBoost *= Math.pow(0.06, dt)
        if (scrollBoost < 0.5) scrollBoost = 0
      }

      if (variant === 'curved') {
        const baseSpeed = Number(speed) || 68
        const currentSpeed = baseSpeed + scrollBoost
        const dist = currentSpeed * dt
        busX += dist
        if (busX > 1520) busX = -210

        bgX += (baseSpeed * 0.48 + scrollBoost * 0.35) * dt
        if (bgX > 1500) bgX = -140

        wheelAngle = (wheelAngle + dist * 6.2) % 360
        dashOffset = (dashOffset + dist * 0.45) % 60
      } else {
        // Total travel across card: ~speed seconds per pass (default 12s)
        const durationSec = Math.max(4, Number(speed) || 12)
        const span = vbWidth + flatBusW + 30
        const pxPerSec = span / durationSec
        const dist = pxPerSec * dt

        busX += dist
        if (busX > vbWidth + 18) busX = -flatBusW - 12

        wheelAngle = (wheelAngle + dist * 10.5) % 360
        dashOffset = (dashOffset + dist * 0.55) % 30
      }

      updateTransforms(now)
      rafId = window.requestAnimationFrame(tick)
    }

    const ensureLoop = () => {
      if (isVisible && isDocumentVisible && rafId === null) {
        lastTime = null
        rafId = window.requestAnimationFrame(tick)
      }
    }

    const handleScroll = () => {
      if (!boostOnScroll) return
      const currentY = window.scrollY || 0
      const delta = Math.abs(currentY - lastScrollY)
      lastScrollY = currentY
      if (delta > 0) {
        scrollBoost = Math.min(260, scrollBoost + delta * 1.4)
      }
    }

    const handleVisibilityChange = () => {
      isDocumentVisible = !document.hidden
      if (!isDocumentVisible && rafId !== null) {
        window.cancelAnimationFrame(rafId)
        rafId = null
        lastTime = null
      } else {
        ensureLoop()
      }
    }

    let observer = null
    if (typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[0]
          isVisible = Boolean(entry?.isIntersecting)
          if (!isVisible && rafId !== null) {
            window.cancelAnimationFrame(rafId)
            rafId = null
            lastTime = null
          } else {
            ensureLoop()
          }
        },
        { threshold: 0.02 }
      )
      observer.observe(el)
    }

    if (boostOnScroll) window.addEventListener('scroll', handleScroll, { passive: true })
    document.addEventListener('visibilitychange', handleVisibilityChange)
    updateTransforms(0)
    ensureLoop()

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      if (observer) observer.disconnect()
      if (boostOnScroll) window.removeEventListener('scroll', handleScroll)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [variant, speed, boostOnScroll, reducedMotion, vbWidth, flatBusW, flatBusScale])

  if (variant === 'curved') {
    return (
      <div
        ref={containerRef}
        aria-hidden="true"
        className="w-full overflow-hidden pointer-events-none select-none"
      >
        <svg
          viewBox="0 0 1440 120"
          preserveAspectRatio="xMidYMax slice"
          className={`w-full block ${className || 'h-[76px] sm:h-[98px] md:h-[116px]'}`}
        >
          <defs>
            <linearGradient id={roadGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#08165C" />
              <stop offset="48%" stopColor="#040C38" />
              <stop offset="100%" stopColor="#020726" />
            </linearGradient>
            <linearGradient id={bodyGradId} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#002CA8" />
              <stop offset="60%" stopColor="#0040FF" />
              <stop offset="100%" stopColor="#1D5EFF" />
            </linearGradient>
            <linearGradient id={beamGradId} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#FFB400" stopOpacity="0.45" />
              <stop offset="100%" stopColor="#FFB400" stopOpacity="0" />
            </linearGradient>
          </defs>

          {/* Subtle horizon arch top shoulder */}
          <path d="M0,48 Q720,30 1440,48 L1440,120 L0,120 Z" fill={`url(#${roadGradId})`} />

          {/* Upper curb / shoulder highlight */}
          <path d="M0,48 Q720,30 1440,48" fill="none" stroke="rgba(143, 176, 255, 0.34)" strokeWidth="2" />

          {/* Background lane line (subtle) */}
          <path d="M0,66 Q720,49 1440,66" fill="none" stroke="rgba(255, 255, 255, 0.14)" strokeWidth="1.25" />

          {/* Distant desktop background vehicle */}
          {showBgVehicle && (
            <g ref={bgCar1Ref} className="hidden sm:inline" transform="translate(960, 0)" opacity="0.65">
              <g transform="translate(0, -14)">
                <rect x="0" y="34" width="66" height="22" rx="6" fill="#10227A" stroke="rgba(143,176,255,0.4)" strokeWidth="1" />
                <rect x="8" y="38" width="16" height="8" rx="2" fill="#8FB0FF" opacity="0.55" />
                <rect x="27" y="38" width="16" height="8" rx="2" fill="#8FB0FF" opacity="0.55" />
                <rect x="46" y="38" width="12" height="8" rx="2" fill="#8FB0FF" opacity="0.7" />
                <rect x="0" y="50" width="66" height="2.5" fill="#FFB400" opacity="0.75" />
                <circle cx="15" cy="58" r="5" fill="#0B133D" stroke="#8FB0FF" strokeWidth="1.5" />
                <circle cx="51" cy="58" r="5" fill="#0B133D" stroke="#8FB0FF" strokeWidth="1.5" />
              </g>
            </g>
          )}

          {/* Animated scrolling amber dashed center divider */}
          <path
            ref={dashLineRef}
            d="M0,85 Q720,69 1440,85"
            fill="none"
            stroke="#FFB400"
            strokeWidth="3"
            strokeDasharray="24 18"
            strokeLinecap="round"
            opacity="0.9"
          />

          {/* Ground shadow / foreground edge */}
          <path d="M0,108 Q720,94 1440,108" fill="none" stroke="rgba(255, 255, 255, 0.16)" strokeWidth="1.5" />

          {/* Bottom seamless apron blending cleanly into Stats section border */}
          <rect x="0" y="114" width="1440" height="6" fill="var(--surface)" opacity="0.18" />

          {/* Foreground Moving Side-View Nammooru City Bus */}
          {showBus && (
            <g ref={busGroupRef} transform="translate(220, 0)">
              <CityBusSvg
                routeBadge={routeBadge}
                bodyGradId={bodyGradId}
                beamGradId={beamGradId}
                wheelRearRef={wheelRearRef}
                wheelFrontRef={wheelFrontRef}
                variant="curved"
              />
            </g>
          )}
        </svg>
      </div>
    )
  }

  // Flat compact city road for HeroBlock
  const curbY = 14
  const centerDashY = curbY + Math.round(asphaltH * 0.56)
  const laneHighlightY = curbY + Math.round(asphaltH * 0.25)

  return (
    <div
      ref={containerRef}
      data-testid="hero-road-strip"
      aria-hidden="true"
      className={`w-full shrink-0 overflow-hidden pointer-events-none select-none ${className}`}
    >
      <svg
        viewBox={`0 0 ${vbWidth} ${flatSvgH}`}
        className="w-full block"
        style={{ height: `${flatSvgH}px` }}
      >
        <defs>
          <linearGradient id={roadGradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#07134D" />
            <stop offset="55%" stopColor="#040B33" />
            <stop offset="100%" stopColor="#020620" />
          </linearGradient>
          <linearGradient id={bodyGradId} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#002CA8" />
            <stop offset="55%" stopColor="#0040FF" />
            <stop offset="100%" stopColor="#1D5EFF" />
          </linearGradient>
          <linearGradient id={beamGradId} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#FFB400" stopOpacity="0.48" />
            <stop offset="100%" stopColor="#FFB400" stopOpacity="0" />
          </linearGradient>
        </defs>

        {/* Subtle skyline blocks & bus-stop sign silhouette behind road edge (10-14% light blue opacity) */}
        {showSkyline && (
          <g fill="#8FB0FF" fillOpacity="0.13">
            <rect x={vbWidth * 0.08} y="4" width="18" height="10" rx="1.5" />
            <rect x={vbWidth * 0.08 + 21} y="1" width="14" height="13" rx="1.5" />
            <rect x={vbWidth * 0.56} y="5" width="22" height="9" rx="1.5" />
            <rect x={vbWidth * 0.56 + 25} y="2" width="15" height="12" rx="1.5" />
            {/* Simple bus-stop post + shelter sign */}
            <rect x={vbWidth * 0.85} y="3" width="2" height="11" rx="0.8" />
            <rect x={vbWidth * 0.85 - 4} y="1" width="10" height="5" rx="1.2" />
          </g>
        )}

        {/* Dark navy flat asphalt road strip (28-34px tall) */}
        <rect x="0" y={curbY} width={vbWidth} height={asphaltH} fill={`url(#${roadGradId})`} />

        {/* Subtle lighter lane highlight */}
        <line
          x1="0"
          y1={laneHighlightY}
          x2={vbWidth}
          y2={laneHighlightY}
          stroke="rgba(255, 255, 255, 0.1)"
          strokeWidth="1"
        />

        {/* Thin lighter top and bottom curb lines */}
        <line
          x1="0"
          y1={curbY + 0.75}
          x2={vbWidth}
          y2={curbY + 0.75}
          stroke="rgba(143, 176, 255, 0.42)"
          strokeWidth="1.5"
        />
        <line
          x1="0"
          y1={flatSvgH - 1}
          x2={vbWidth}
          y2={flatSvgH - 1}
          stroke="rgba(143, 176, 255, 0.24)"
          strokeWidth="1"
        />

        {/* Animated dashed amber center line (transform-only translation) */}
        <g ref={dashLineRef}>
          <line
            x1="-60"
            y1={centerDashY}
            x2={vbWidth + 60}
            y2={centerDashY}
            stroke="#FFB400"
            strokeWidth="2.5"
            strokeDasharray="16 14"
            strokeLinecap="round"
            opacity="0.92"
          />
        </g>

        {/* Small animated side-view Nammooru City Bus */}
        {showBus && (
          <g ref={busGroupRef} transform={`translate(${Math.min(80, vbWidth * 0.15)}, 9.5) scale(${flatBusScale})`}>
            <CityBusSvg
              routeBadge={routeBadge}
              bodyGradId={bodyGradId}
              beamGradId={beamGradId}
              wheelRearRef={wheelRearRef}
              wheelFrontRef={wheelFrontRef}
              variant="flat"
            />
          </g>
        )}
      </svg>
    </div>
  )
}
