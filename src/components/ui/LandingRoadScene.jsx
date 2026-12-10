import RoadStrip from './RoadStrip'

/**
 * LandingRoadScene — Full-width dark-navy curved road scene with a continuous
 * side-view brand blue & amber city bus ("200A") that drives left-to-right,
 * boosts forward on page scroll (never reverses), pauses when off-screen or hidden,
 * and respects prefers-reduced-motion.
 */
export default function LandingRoadScene() {
  return (
    <div className="absolute bottom-0 left-0 right-0 w-full overflow-hidden pointer-events-none select-none z-20">
      <RoadStrip
        variant="curved"
        speed={68}
        showBus={true}
        routeBadge="200A"
        showBgVehicle={true}
        boostOnScroll={true}
        className="h-[76px] sm:h-[98px] md:h-[116px]"
      />
    </div>
  )
}
