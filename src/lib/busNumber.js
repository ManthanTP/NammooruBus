/**
 * Bus registration number normalization, validation, and masked owner privacy helpers.
 * Example: "KA 63 H 9686", "ka-63-h-9686", "KA63H9686" -> "KA63H9686".
 */

export function normalizeBusReg(regNo) {
  return String(regNo || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
}

export function isValidBusReg(regNo) {
  const norm = normalizeBusReg(regNo)
  if (norm.length < 6 || norm.length > 13) return false
  // Standard Indian vehicle registration pattern (e.g. KA25F1234, KA63H9686) or 6-13 alnum fallback
  return /^[A-Z]{2}[0-9]{1,2}[A-Z]{0,3}[0-9]{1,4}$/.test(norm) || /^[A-Z0-9]{6,13}$/.test(norm)
}

export function maskDriverName(name) {
  const clean = String(name || '').trim()
  if (!clean) return 'An****'
  const parts = clean.split(/\s+/).filter(Boolean)
  const first = parts[0]
  if (first.length <= 2) return `${first}****`
  return `${first.slice(0, 2)}****`
}
