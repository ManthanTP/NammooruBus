/**
 * Unified crowd level resolution rule for Nammooru Bus.
 *
 * Rule:
 * 1) Latest driver-set crowd level if newer than 10 minutes
 * 2) Else majority of passenger crowd reports in the last 10 minutes
 * 3) Else 'unknown' (old reports expire)
 */

export const CROWD_WINDOW_MS = 10 * 60 * 1000

const VALID_LEVELS = new Set(['empty', 'moderate', 'full'])

/**
 * Normalizes numeric (1/2/3) or string crowd levels into 'empty' | 'moderate' | 'full' | null.
 */
export function normalizeCrowdLevel(level) {
  if (level === 1 || level === '1' || level === 'empty') return 'empty'
  if (level === 2 || level === '2' || level === 'moderate') return 'moderate'
  if (level === 3 || level === '3' || level === 'full') return 'full'
  return null
}

export function crowdSeverity(level) {
  const norm = normalizeCrowdLevel(level)
  if (norm === 'full') return 3
  if (norm === 'moderate') return 2
  if (norm === 'empty') return 1
  return 0
}

/**
 * Resolves the effective crowd level shown to passengers.
 *
 * @param {Object} params
 * @param {string|number|null} [params.driverCrowdLevel]
 * @param {string|number|null} [params.driverCrowdUpdatedAt]
 * @param {Array<{level:string|number, created_at:string|number}>} [params.passengerReports]
 * @param {number} [params.now=Date.now()]
 * @returns {{ level: 'empty'|'moderate'|'full'|'unknown', source: 'driver'|'passengers'|'expired', recentReportCount: number }}
 */
export function resolveCrowdLevel({
  driverCrowdLevel,
  driverCrowdUpdatedAt,
  passengerReports = [],
  now = Date.now(),
} = {}) {
  const recentReports = (passengerReports || [])
    .map((r) => {
      const level = normalizeCrowdLevel(r?.level)
      const ts = r?.created_at ? new Date(r.created_at).getTime() : NaN
      return { level, ts }
    })
    .filter((r) => r.level && Number.isFinite(r.ts) && now - r.ts >= 0 && now - r.ts <= CROWD_WINDOW_MS)
    .sort((a, b) => b.ts - a.ts)

  const normDriver = normalizeCrowdLevel(driverCrowdLevel)
  const driverTs = driverCrowdUpdatedAt ? new Date(driverCrowdUpdatedAt).getTime() : NaN

  if (normDriver && Number.isFinite(driverTs) && now - driverTs >= 0 && now - driverTs <= CROWD_WINDOW_MS) {
    return {
      level: normDriver,
      source: 'driver',
      recentReportCount: recentReports.length,
    }
  }

  if (recentReports.length > 0) {
    const counts = { empty: 0, moderate: 0, full: 0 }
    for (const r of recentReports) {
      counts[r.level] += 1
    }
    let bestLevel = recentReports[0].level
    let bestCount = -1
    // Iterate in recency order so ties break toward most recent report
    for (const r of recentReports) {
      if (counts[r.level] > bestCount && VALID_LEVELS.has(r.level)) {
        bestCount = counts[r.level]
        bestLevel = r.level
      }
    }
    return {
      level: bestLevel,
      source: 'passengers',
      recentReportCount: recentReports.length,
    }
  }

  return {
    level: 'unknown',
    source: 'expired',
    recentReportCount: 0,
  }
}
