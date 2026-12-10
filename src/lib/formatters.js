/**
 * Helper to get the localized name of a stop, route, or place.
 * Falls back to name_en if the selected language text is missing.
 *
 * @param {Object} row - Object containing name_en and optionally name_kn
 * @param {string} lang - 'en' | 'kn'
 * @returns {string}
 */
export function localName(row, lang = 'en') {
  if (!row) return ''
  if (lang === 'kn' && row.name_kn && row.name_kn.trim() !== '') {
    return row.name_kn
  }
  return row.name_en || ''
}

/**
 * Extracts and formats the signed-in user's display first name for greetings:
 * - First word of profile full_name (or user metadata full_name), capitalized, max 14 chars (with '…' if longer)
 * - Else email local-part before '@', ASCII letters only, capitalized, max 14 chars
 * - Else null
 */
export function formatGreetingName({ user = null, profile = null } = {}) {
  if (!user && !profile) return null
  const rawFull = String(profile?.full_name || user?.user_metadata?.full_name || '').trim()
  let candidate = ''

  if (rawFull) {
    candidate = rawFull.split(/\s+/)[0] || ''
  } else if (user?.email) {
    const localPart = String(user.email).split('@')[0] || ''
    candidate = localPart.replace(/[^a-zA-Z]/g, '')
  }

  if (!candidate) return null
  const capitalized = candidate.charAt(0).toUpperCase() + candidate.slice(1)
  if (capitalized.length > 14) {
    return `${capitalized.slice(0, 13)}…`
  }
  return capitalized
}

/**
 * Formats the Home hero greeting string for English or Kannada.
 */
export function formatHeroGreeting({ user = null, profile = null, lang = 'en' } = {}) {
  const isKn = String(lang || '').startsWith('kn')
  const name = user ? formatGreetingName({ user, profile }) : null
  if (name) {
    return isKn ? `ನಮಸ್ಕಾರ, ${name} 👋` : `Namaskara, ${name} 👋`
  }
  return isKn ? 'ನಮಸ್ಕಾರ 👋' : 'Namaskara 👋'
}
