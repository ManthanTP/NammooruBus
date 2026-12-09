import { describe, it, expect } from 'vitest'
import {
  MAX_KEY_ATTEMPTS,
  LOCKOUT_DURATIONS_SEC,
  getLockDurationSeconds,
  formatLockCountdown,
} from '@/lib/keyLockout'

/**
 * Pure mirror of Migration 004's server-side shared lock enforcement
 * (_key_lock_identifiers, _read_key_lock, _record_key_failure, _reset_key_locks).
 */
function createServerKeyVerifier(secretValue = 'SERVER-SECRET-2026') {
  const locks = new Map() // key = `${kind}:${identifier}` -> { failed_count, strike_level, locked_until }

  const identifiersFor = ({ userId = null, email = '', deviceId = '' }) => {
    const ids = []
    if (userId) ids.push(`uid:${userId}`)
    const cleanEmail = String(email || '').trim().toLowerCase()
    if (cleanEmail) ids.push(`email:${cleanEmail}`)
    const cleanDev = String(deviceId || '').trim()
    if (cleanDev) ids.push(`dev:${cleanDev}`)
    return ids.length ? ids : ['anon:global']
  }

  return {
    verify({ kind, providedKey, userId = null, email = '', deviceId = '', nowMs }) {
      const ids = identifiersFor({ userId, email, deviceId })

      // 1. Refuse even checking the key if ANY matching identifier is actively locked
      let activeRow = null
      for (const id of ids) {
        const row = locks.get(`${kind}:${id}`)
        if (row && row.locked_until !== null && row.locked_until > nowMs) {
          if (!activeRow || row.locked_until > activeRow.locked_until) {
            activeRow = row
          }
        }
      }
      if (activeRow) {
        return {
          ok: false,
          code: 'locked',
          locked: true,
          remaining_seconds: Math.ceil((activeRow.locked_until - nowMs) / 1000),
          strike_level: activeRow.strike_level,
          remaining_attempts: 0,
        }
      }

      // 2. Compare secret when not locked
      if (String(providedKey || '').trim() === secretValue) {
        for (const id of ids) {
          locks.delete(`${kind}:${id}`)
        }
        return { ok: true, locked: false, strike_level: 0, remaining_attempts: 3, remaining_seconds: 0 }
      }

      // 3. Failure -> accumulate failed_count across identifiers; on 3rd failure escalate strike & lock
      let baselineFailed = 0
      let baselineStrike = 0
      for (const id of ids) {
        const row = locks.get(`${kind}:${id}`)
        if (!row) continue
        const effFailed = row.locked_until !== null && row.locked_until <= nowMs ? 0 : row.failed_count
        if (effFailed > baselineFailed) baselineFailed = effFailed
        if (row.strike_level > baselineStrike) baselineStrike = row.strike_level
      }

      let newFailed = baselineFailed + 1
      let newStrike = baselineStrike
      let newLockedUntil = null
      if (newFailed >= MAX_KEY_ATTEMPTS) {
        newStrike = baselineStrike + 1
        newFailed = 0
        newLockedUntil = nowMs + getLockDurationSeconds(newStrike) * 1000
      }

      for (const id of ids) {
        locks.set(`${kind}:${id}`, {
          failed_count: newFailed,
          strike_level: newStrike,
          locked_until: newLockedUntil,
        })
      }

      if (newLockedUntil !== null) {
        return {
          ok: false,
          code: 'locked',
          locked: true,
          remaining_seconds: getLockDurationSeconds(newStrike),
          strike_level: newStrike,
          remaining_attempts: 0,
        }
      }

      return {
        ok: false,
        code: kind === 'admin' ? 'invalid_admin_key' : 'invalid_driver_key',
        locked: false,
        remaining_seconds: 0,
        strike_level: newStrike,
        remaining_attempts: MAX_KEY_ATTEMPTS - newFailed,
      }
    },

    getRow(kind, identifier) {
      return locks.get(`${kind}:${identifier}`)
    },
  }
}

describe('Task B: Shared Progressive Key Lockouts (Admin + Driver)', () => {
  it('defines exact escalating durations (1m, 5m, 15m, 1h, 24h) and formats countdowns', () => {
    expect(LOCKOUT_DURATIONS_SEC).toEqual([60, 300, 900, 3600, 86400])
    expect(getLockDurationSeconds(1)).toBe(60)
    expect(getLockDurationSeconds(2)).toBe(300)
    expect(getLockDurationSeconds(3)).toBe(900)
    expect(getLockDurationSeconds(4)).toBe(3600)
    expect(getLockDurationSeconds(5)).toBe(86400)
    expect(getLockDurationSeconds(8)).toBe(86400)

    expect(formatLockCountdown(299)).toBe('04:59')
    expect(formatLockCountdown(60)).toBe('01:00')
    expect(formatLockCountdown(3600)).toBe('01:00:00')
    expect(formatLockCountdown(86400)).toBe('24:00:00')
  })

  it('locks on 3rd wrong try, refuses correct key while locked, and survives cleared device storage', () => {
    const server = createServerKeyVerifier('TRUE-ADMIN-KEY')
    const t0 = 1_700_000_000_000

    // Attempt 1 & 2 -> 2 attempts left, then 1 attempt left
    const r1 = server.verify({ kind: 'admin', providedKey: 'bad1', email: 'boss@nammooru.in', deviceId: 'dev-A', nowMs: t0 })
    expect(r1.locked).toBe(false)
    expect(r1.remaining_attempts).toBe(2)

    const r2 = server.verify({ kind: 'admin', providedKey: 'bad2', email: 'boss@nammooru.in', deviceId: 'dev-A', nowMs: t0 + 1000 })
    expect(r2.locked).toBe(false)
    expect(r2.remaining_attempts).toBe(1)

    // Attempt 3 -> 1st lock = 60 seconds
    const r3 = server.verify({ kind: 'admin', providedKey: 'bad3', email: 'boss@nammooru.in', deviceId: 'dev-A', nowMs: t0 + 2000 })
    expect(r3.locked).toBe(true)
    expect(r3.strike_level).toBe(1)
    expect(r3.remaining_seconds).toBe(60)

    // Even the RIGHT key is REFUSED while locked AND even if localStorage/deviceId was wiped!
    const blockedRightKey = server.verify({
      kind: 'admin',
      providedKey: 'TRUE-ADMIN-KEY',
      email: 'boss@nammooru.in',
      deviceId: 'fresh-wiped-device-B',
      nowMs: t0 + 10_000,
    })
    expect(blockedRightKey.ok).toBe(false)
    expect(blockedRightKey.locked).toBe(true)
    expect(blockedRightKey.remaining_seconds).toBe(52)
  })

  it('escalates strikes 2->5m, 3->15m, 4->1h, 5->24h and resets strike level after a valid key', () => {
    const server = createServerKeyVerifier('DRIVER-DEPOT-KEY')
    let now = 1_700_000_000_000
    const email = 'driver@nammooru.in'

    const failThreeTimes = () => {
      server.verify({ kind: 'driver', providedKey: 'x', email, deviceId: 'dev1', nowMs: now + 100 })
      server.verify({ kind: 'driver', providedKey: 'x', email, deviceId: 'dev1', nowMs: now + 200 })
      return server.verify({ kind: 'driver', providedKey: 'x', email, deviceId: 'dev1', nowMs: now + 300 })
    }

    // Strike 1 -> 1 min
    const s1 = failThreeTimes()
    expect(s1.strike_level).toBe(1)
    expect(s1.remaining_seconds).toBe(60)
    now += 61_000

    // Strike 2 -> 5 min
    const s2 = failThreeTimes()
    expect(s2.strike_level).toBe(2)
    expect(s2.remaining_seconds).toBe(300)
    now += 301_000

    // Strike 3 -> 15 min
    const s3 = failThreeTimes()
    expect(s3.strike_level).toBe(3)
    expect(s3.remaining_seconds).toBe(900)
    now += 901_000

    // Strike 4 -> 1 hr (3600s)
    const s4 = failThreeTimes()
    expect(s4.strike_level).toBe(4)
    expect(s4.remaining_seconds).toBe(3600)
    now += 3_601_000

    // Strike 5 -> 24 hr (86400s)
    const s5 = failThreeTimes()
    expect(s5.strike_level).toBe(5)
    expect(s5.remaining_seconds).toBe(86400)
    now += 86_401_000

    // Valid key after timer resets strikes completely -> next single failure gives 2 attempts left cleanly
    const okRes = server.verify({ kind: 'driver', providedKey: 'DRIVER-DEPOT-KEY', email, deviceId: 'dev1', nowMs: now })
    expect(okRes.ok).toBe(true)
    expect(server.getRow('driver', `email:${email}`)).toBeUndefined()

    const freshFail = server.verify({ kind: 'driver', providedKey: 'wrong', email, deviceId: 'dev1', nowMs: now + 1000 })
    expect(freshFail.strike_level).toBe(0)
    expect(freshFail.remaining_attempts).toBe(2)
  })
})
