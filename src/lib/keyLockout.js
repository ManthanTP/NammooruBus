import { useState, useEffect, useCallback } from 'react'
import { supabase } from '@/lib/supabase'

/**
 * Escalating lockout durations (in seconds) triggered on every 3rd failed key attempt:
 * Strike 1 -> 1 min, Strike 2 -> 5 min, Strike 3 -> 15 min, Strike 4 -> 1 hr, Strike 5+ -> 24 hrs.
 */
export const MAX_KEY_ATTEMPTS = 3
export const LOCKOUT_DURATIONS_SEC = [60, 300, 900, 3600, 86400]

export function getLockDurationSeconds(strikeLevel) {
  const idx = Math.max(0, Math.min(LOCKOUT_DURATIONS_SEC.length - 1, (Number(strikeLevel) || 1) - 1))
  return LOCKOUT_DURATIONS_SEC[idx]
}

export function formatLockCountdown(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0))
  const hours = Math.floor(sec / 3600)
  const mins = Math.floor((sec % 3600) / 60)
  const secs = sec % 60
  const mm = String(mins).padStart(2, '0')
  const ss = String(secs).padStart(2, '0')
  if (hours > 0) {
    const hh = String(hours).padStart(2, '0')
    return `${hh}:${mm}:${ss}`
  }
  return `${mm}:${ss}`
}

export function getDeviceFingerprint() {
  if (typeof window === 'undefined') return 'ssr-device'
  try {
    let id = window.localStorage.getItem('nb_device_id')
    if (!id) {
      id =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `dev_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`
      window.localStorage.setItem('nb_device_id', id)
    }
    return id
  } catch {
    return 'fallback-device'
  }
}

export async function fetchKeyLockStatus(kind, email = '') {
  try {
    const { data, error } = await supabase.rpc('get_key_lock_status', {
      p_kind: kind,
      p_email: String(email || '').trim().toLowerCase() || null,
      p_device_id: getDeviceFingerprint(),
    })
    if (error || !data) {
      return { locked: false, remainingSeconds: 0, remainingAttempts: MAX_KEY_ATTEMPTS, strikeLevel: 0 }
    }
    return {
      locked: Boolean(data.locked),
      remainingSeconds: Math.max(0, Number(data.remaining_seconds) || 0),
      remainingAttempts:
        data.remaining_attempts !== undefined ? Math.max(0, Number(data.remaining_attempts)) : MAX_KEY_ATTEMPTS,
      strikeLevel: Math.max(0, Number(data.strike_level) || 0),
      lockedUntil: data.locked_until || null,
    }
  } catch {
    return { locked: false, remainingSeconds: 0, remainingAttempts: MAX_KEY_ATTEMPTS, strikeLevel: 0 }
  }
}

/**
 * Shared React hook for Admin and Driver secret key lockout enforcement.
 * Syncs lock state with Supabase RPC on mount/email change and counts down live every second.
 */
export function useKeyLockout(kind, email = '') {
  const [remainingSeconds, setRemainingSeconds] = useState(0)
  const [remainingAttempts, setRemainingAttempts] = useState(MAX_KEY_ATTEMPTS)
  const [strikeLevel, setStrikeLevel] = useState(0)
  const [wrongAttemptMessage, setWrongAttemptMessage] = useState(false)

  const syncFromServer = useCallback(async () => {
    const status = await fetchKeyLockStatus(kind, email)
    setRemainingSeconds(status.remainingSeconds)
    setRemainingAttempts(status.remainingAttempts)
    setStrikeLevel(status.strikeLevel)
    if (!status.locked && status.remainingSeconds === 0) {
      setWrongAttemptMessage(false)
    }
  }, [kind, email])

  useEffect(() => {
    const timer = setTimeout(() => {
      syncFromServer()
    }, 250)
    return () => clearTimeout(timer)
  }, [syncFromServer])

  useEffect(() => {
    if (remainingSeconds <= 0) return undefined
    const interval = setInterval(() => {
      setRemainingSeconds((prev) => {
        if (prev <= 1) {
          setWrongAttemptMessage(false)
          setRemainingAttempts(MAX_KEY_ATTEMPTS)
          return 0
        }
        return prev - 1
      })
    }, 1000)
    return () => clearInterval(interval)
  }, [remainingSeconds])

  const applyServerResult = useCallback((res) => {
    if (!res) return
    if (res.ok) {
      setRemainingSeconds(0)
      setRemainingAttempts(MAX_KEY_ATTEMPTS)
      setStrikeLevel(0)
      setWrongAttemptMessage(false)
      return
    }
    const remSec = Math.max(0, Number(res.remaining_seconds) || 0)
    const remAtt = res.remaining_attempts !== undefined ? Math.max(0, Number(res.remaining_attempts)) : null
    const strike = Math.max(0, Number(res.strike_level) || 0)
    setStrikeLevel(strike)
    if (res.locked || remSec > 0) {
      setRemainingSeconds(remSec)
      setRemainingAttempts(0)
      setWrongAttemptMessage(false)
    } else if (remAtt !== null) {
      setRemainingAttempts(remAtt)
      setWrongAttemptMessage(true)
    }
  }, [])

  return {
    isLocked: remainingSeconds > 0,
    remainingSeconds,
    formattedCountdown: formatLockCountdown(remainingSeconds),
    remainingAttempts,
    strikeLevel,
    wrongAttemptMessage,
    applyServerResult,
    syncFromServer,
  }
}
