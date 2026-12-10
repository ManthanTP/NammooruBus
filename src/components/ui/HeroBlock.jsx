import { Link } from 'react-router-dom'
import RoadStrip from './RoadStrip'

/**
 * HeroBlock — gradient block with radius 28, overlapping rounded slabs echoing the N,
 * personalized greeting, optional guest sign-in CTA, and shared flat RoadStrip at bottom.
 * Enforces .on-brand with pure white greeting & title, high-contrast tagline/CTA, and zero text/road overlap.
 */
export default function HeroBlock({
  greeting = 'Namaskara 👋',
  title = 'Where are you going?',
  subtitle = 'Our town. Our bus. • Hubballi-Dharwad',
  guestCta = null,
  children,
  className = '',
}) {
  return (
    <div
      data-testid="home-hero-banner"
      className={`relative rounded-[28px] on-brand pt-4 pb-0 overflow-hidden flex flex-col justify-between ${className}`}
      style={{ background: 'var(--gradient-brand)', color: 'var(--on-brand)' }}
    >
      {/* Background overlapping rounded slabs echoing the "N" of the logo */}
      <div
        className="absolute -top-12 -right-8 w-44 h-44 rounded-[40px] opacity-15 pointer-events-none transform rotate-12"
        style={{ background: '#0040FF' }}
      />
      <div
        className="absolute -top-6 -right-16 w-48 h-48 rounded-[48px] opacity-20 pointer-events-none transform -rotate-6"
        style={{ background: '#00136E' }}
      />

      {/* Hero content (flex item stacked cleanly above the road strip) */}
      <div className="relative z-10 px-5 pb-1.5 space-y-0.5 min-w-0">
        <span
          data-testid="hero-greeting"
          className="text-[11px] min-[360px]:text-xs font-bold tracking-wide block truncate whitespace-nowrap"
          style={{ color: 'var(--on-brand)' }}
        >
          {greeting}
        </span>
        <h1
          className="text-2xl md:text-3xl font-extrabold font-heading tracking-tight leading-tight"
          style={{ color: 'var(--on-brand)' }}
        >
          {title}
        </h1>
        {subtitle && (
          <p
            data-testid="hero-subtitle"
            className={`text-xs font-medium truncate ${guestCta ? 'hidden min-[360px]:block' : ''}`}
            style={{ color: 'rgba(255, 255, 255, 0.88)' }}
          >
            {subtitle}
          </p>
        )}
        {guestCta && (
          <Link
            to={guestCta.to}
            data-testid="hero-guest-signin"
            className="inline-flex items-center text-[11px] font-bold underline underline-offset-2 pt-0.5 transition opacity-95 hover:opacity-100"
            style={{ color: 'var(--on-brand)', textDecorationColor: '#FFB400' }}
          >
            <span>{guestCta.label}</span>
          </Link>
        )}
        {children && <div className="mt-2">{children}</div>}
      </div>

      {/* Shared city road strip with driving Route 12 bus */}
      <RoadStrip
        variant="flat"
        height={32}
        speed={12}
        showBus={true}
        showSkyline={true}
        routeBadge="12"
      />
    </div>
  )
}
