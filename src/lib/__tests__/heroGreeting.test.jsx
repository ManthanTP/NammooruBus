import React from 'react'
import { describe, it, expect } from 'vitest'
import { renderToString } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { formatGreetingName, formatHeroGreeting } from '../formatters'
import HeroBlock from '@/components/ui/HeroBlock'
import LandingRoadScene from '@/components/ui/LandingRoadScene'

function extractText(html) {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
}

describe('Home Hero Greeting & RoadStrip', () => {
  it('formats signed-in user first name cleanly and preserves name in Kannada', () => {
    const user = { id: 'u1', email: 'manthan@example.com' }
    const profile = { full_name: 'Manthan T Patel' }

    expect(formatGreetingName({ user, profile })).toBe('Manthan')
    expect(formatHeroGreeting({ user, profile, lang: 'en' })).toBe('Namaskara, Manthan 👋')
    expect(formatHeroGreeting({ user, profile, lang: 'kn' })).toBe('ನಮಸ್ಕಾರ, Manthan 👋')
  })

  it('capitalizes first letter, falls back to email letters, and truncates > 14 chars with ellipsis', () => {
    expect(formatGreetingName({ user: { id: 'u2' }, profile: { full_name: 'arjun kumar' } })).toBe('Arjun')
    expect(
      formatGreetingName({ user: { id: 'u3', email: 'rajesh.123_bus@gmail.com' }, profile: {} })
    ).toBe('Rajeshbus')

    const long = formatGreetingName({
      user: { id: 'u4' },
      profile: { full_name: 'Thiruvananthapuram Kumar' },
    })
    expect(long.length).toBeLessThanOrEqual(14)
    expect(long.endsWith('…')).toBe(true)
  })

  it('formats guest greeting without name or comma in both languages', () => {
    expect(formatHeroGreeting({ user: null, profile: null, lang: 'en' })).toBe('Namaskara 👋')
    expect(formatHeroGreeting({ user: null, profile: null, lang: 'kn' })).toBe('ನಮಸ್ಕಾರ 👋')
  })

  it('renders HeroBlock with shared RoadStrip (badge 12) and shows guest CTA only when provided', () => {
    const guestHtml = renderToString(
      <MemoryRouter>
        <HeroBlock
          greeting={formatHeroGreeting({ user: null, profile: null, lang: 'en' })}
          title="Nammooru Bus"
          subtitle="Our town. Our bus. • Hubballi-Dharwad"
          guestCta={{ label: 'Sign in to save your trips', to: '/login' }}
        />
      </MemoryRouter>
    )
    expect(extractText(guestHtml)).toContain('Namaskara 👋')
    expect(extractText(guestHtml)).toContain('Sign in to save your trips')
    expect(guestHtml).toContain('hero-road-strip')
    expect(guestHtml).toContain('>12<')

    const userHtml = renderToString(
      <MemoryRouter>
        <HeroBlock
          greeting={formatHeroGreeting({
            user: { id: 'u1', email: 'm@x.com' },
            profile: { full_name: 'Manthan T Patel' },
            lang: 'en',
          })}
          title="Nammooru Bus"
          subtitle="Our town. Our bus. • Hubballi-Dharwad"
          guestCta={null}
        />
      </MemoryRouter>
    )
    expect(extractText(userHtml)).toContain('Namaskara, Manthan 👋')
    expect(userHtml).not.toContain('hero-guest-signin')
    expect(userHtml).toContain('>12<')
  })

  it('renders LandingRoadScene delegating to shared RoadStrip with route badge 200A', () => {
    const html = renderToString(<LandingRoadScene />)
    expect(html).toContain('>200A<')
  })
})
