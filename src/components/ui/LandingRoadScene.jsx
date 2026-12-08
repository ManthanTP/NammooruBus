import { useEffect, useRef, useState } from 'react'

/**
 * LandingRoadScene — Full-width dark-navy curved road scene with a continuous
 * side-view brand blue & amber city bus ("200A") that drives left-to-right,
 * boosts forward on page scroll (never reverses), pauses when off-screen or hidden,
 * and respects prefers-reduced-motion.
 */
export default function LandingRoadScene() {
  const containerRef = useRef(null)
  const busGroupRef = useRef(null)
  const bgCar1Ref = useRef(null)
  const wheelFrontRef = useRef(null)
  const wheelRearRef = useRef(null)
  const dashLineRef = useRef(null)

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
    const el = containerRef.current
    if (!el || reducedMotion || typeof window === 'undefined') return undefined

    let rafId = null
    let lastTime = null
    let isVisible = true
    let isDocumentVisible = !document.hidden

    // Virtual coordinates within SVG viewBox 0..1440
    let busX = 220
    let bgX = 960
    let wheelAngle = 0
    let dashOffset = 0
    let lastScrollY = window.scrollY || 0
    let scrollBoost = 0

    const updateTransforms = (timeMs) => {
      const busEl = busGroupRef.current
      if (busEl) {
        // Subtle road suspension bounce scaled subtly with speed
        const bounce = Math.sin(timeMs * 0.008) * 1.15
        // Gentle road camber follow across the arch (-3.5px at center)
        const progress = Math.max(0, Math.min(1, busX / 1440))
        const curveY = -Math.sin(progress * Math.PI) * 5.5
        busEl.setAttribute('transform', `translate(${busX.toFixed(2)}, ${(curveY + bounce).toFixed(2)})`)
      }

      const bgEl = bgCar1Ref.current
      if (bgEl) {
        const progressBg = Math.max(0, Math.min(1, bgX / 1440))
        const curveBgY = -Math.sin(progressBg * Math.PI) * 3.5
        bgEl.setAttribute('transform', `translate(${bgX.toFixed(2)}, ${curveBgY.toFixed(2)})`)
      }

      if (wheelFrontRef.current) {
        wheelFrontRef.current.setAttribute('transform', `rotate(${wheelAngle.toFixed(1)} 132 71)`)
      }
      if (wheelRearRef.current) {
        wheelRearRef.current.setAttribute('transform', `rotate(${wheelAngle.toFixed(1)} 42 71)`)
      }
      if (dashLineRef.current) {
        dashLineRef.current.setAttribute('stroke-dashoffset', (-dashOffset).toFixed(2))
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

      // Smoothly decay scroll boost, always additive forward (left -> right)
      scrollBoost *= Math.pow(0.06, dt)
      if (scrollBoost < 0.5) scrollBoost = 0

      const baseSpeed = 68 // viewBox units per second
      const speed = baseSpeed + scrollBoost
      const dist = speed * dt

      busX += dist
      if (busX > 1520) {
        busX = -210
      }

      bgX += (baseSpeed * 0.48 + scrollBoost * 0.35) * dt
      if (bgX > 1500) {
        bgX = -140
      }

      wheelAngle = (wheelAngle + dist * 6.2) % 360
      dashOffset = (dashOffset + dist * 0.45) % 60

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
      const currentY = window.scrollY || 0
      const delta = Math.abs(currentY - lastScrollY)
      lastScrollY = currentY
      if (delta > 0) {
        // Strictly positive forward boost regardless of scroll direction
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

    window.addEventListener('scroll', handleScroll, { passive: true })
    document.addEventListener('visibilitychange', handleVisibilityChange)
    updateTransforms(0)
    ensureLoop()

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      if (observer) observer.disconnect()
      window.removeEventListener('scroll', handleScroll)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [reducedMotion])

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className="absolute bottom-0 left-0 right-0 w-full overflow-hidden pointer-events-none select-none z-20"
    >
      {/* Height adjusts cleanly on small phones (~76px) up to desktop (~116px) so the bus stays crisp without dominating */}
      <svg
        viewBox="0 0 1440 120"
        preserveAspectRatio="xMidYMax slice"
        className="w-full h-[76px] sm:h-[98px] md:h-[116px] block"
      >
        <defs>
          <linearGradient id="nbRoadAsphalt" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#08165C" />
            <stop offset="48%" stopColor="#040C38" />
            <stop offset="100%" stopColor="#020726" />
          </linearGradient>
          <linearGradient id="nbBusBody" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#002CA8" />
            <stop offset="60%" stopColor="#0040FF" />
            <stop offset="100%" stopColor="#1D5EFF" />
          </linearGradient>
          <linearGradient id="nbHeadlightBeam" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#FFB400" stopOpacity="0.45" />
            <stop offset="100%" stopColor="#FFB400" stopOpacity="0" />
          </linearGradient>
        </defs>

        {/* Subtle horizon arch top shoulder */}
        <path
          d="M0,48 Q720,30 1440,48 L1440,120 L0,120 Z"
          fill="url(#nbRoadAsphalt)"
        />

        {/* Upper curb / shoulder highlight */}
        <path
          d="M0,48 Q720,30 1440,48"
          fill="none"
          stroke="rgba(143, 176, 255, 0.34)"
          strokeWidth="2"
        />

        {/* Background lane line (subtle) */}
        <path
          d="M0,66 Q720,49 1440,66"
          fill="none"
          stroke="rgba(255, 255, 255, 0.14)"
          strokeWidth="1.25"
        />

        {/* Distant desktop background vehicle (hidden on narrow mobile) */}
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
        <path
          d="M0,108 Q720,94 1440,108"
          fill="none"
          stroke="rgba(255, 255, 255, 0.16)"
          strokeWidth="1.5"
        />

        {/* Bottom seamless apron blending cleanly into Stats section border */}
        <rect x="0" y="114" width="1440" height="6" fill="var(--surface)" opacity="0.18" />

        {/* Foreground Moving Side-View Nammooru City Bus */}
        <g ref={busGroupRef} transform="translate(220, 0)">
          {/* Soft asphalt shadow under bus */}
          <ellipse cx="88" cy="79" rx="76" ry="5.5" fill="#00051F" opacity="0.65" />

          {/* Warm headlight cone */}
          <polygon points="168,54 228,45 228,72 168,65" fill="url(#nbHeadlightBeam)" />

          {/* Bus outer shell (brand blue + rounded city coach silhouette) */}
          <path
            d="M12,18 Q12,10 22,10 L150,10 Q162,10 166,22 L171,44 L171,66 Q171,71 165,71 L16,71 Q10,71 10,65 Z"
            fill="url(#nbBusBody)"
            stroke="#8FB0FF"
            strokeWidth="1.5"
          />

          {/* Roof AC / LED unit */}
          <rect x="44" y="5" width="52" height="5" rx="2.5" fill="#00136E" stroke="#8FB0FF" strokeWidth="1" />

          {/* Amber signature lower beltline stripe */}
          <rect x="11" y="52" width="159" height="6.5" fill="#FFB400" />

          {/* Passenger windows row */}
          <rect x="20" y="21" width="24" height="22" rx="4" fill="#DCE8FF" opacity="0.92" />
          <rect x="48" y="21" width="24" height="22" rx="4" fill="#DCE8FF" opacity="0.92" />
          <rect x="76" y="21" width="24" height="22" rx="4" fill="#DCE8FF" opacity="0.92" />
          <rect x="104" y="21" width="24" height="22" rx="4" fill="#DCE8FF" opacity="0.92" />

          {/* Front windshield + Driver cab */}
          <path d="M133,21 L156,21 L163,43 L133,43 Z" fill="#E8F1FF" />

          {/* Amber LED Route Board above windshield */}
          <rect x="131" y="12.5" width="25" height="6.5" rx="2" fill="#00136E" />
          <text
            x="143.5"
            y="17.8"
            textAnchor="middle"
            fontSize="5.4"
            fontWeight="800"
            fontFamily="monospace"
            fill="#FFB400"
          >
            200A
          </text>

          {/* Subtle roof branding badge */}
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
      </svg>
    </div>
  )
}
