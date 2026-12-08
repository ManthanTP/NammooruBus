import { describe, it, expect } from 'vitest'
import { normalizeBusReg, isValidBusReg, maskDriverName } from '@/lib/busNumber'
import { classifyAuthError } from '@/lib/authErrors'

// Pure simulation of the two-step atomic driver sign-up RPC flow in Migration 003
function simulateAtomicDriverSignup({
  email,
  driverKey,
  configuredKey,
  busRegNo,
  authUsers,
  profilesDb,
  busesDb,
}) {
  const cleanEmail = String(email || '').trim().toLowerCase()
  const normBus = normalizeBusReg(busRegNo)

  // Step 1: verify_driver_signup_prereqs BEFORE auth.signUp()
  if (String(driverKey || '').trim() !== String(configuredKey || '').trim()) {
    return { ok: false, step: 'precheck', code: 'invalid_driver_key' }
  }

  const conflicting = busesDb.find(
    (b) => normalizeBusReg(b.reg_no) === normBus && b.driver_id !== null
  )
  if (conflicting) {
    return { ok: false, step: 'precheck', code: 'bus_taken' }
  }

  // Step 2: auth.signUp()
  if (authUsers.some((u) => u.email.toLowerCase() === cleanEmail)) {
    return { ok: false, step: 'signup', code: 'email_exists' }
  }
  const userId = `usr_${authUsers.length + 1}`
  authUsers.push({ id: userId, email: cleanEmail })

  // Step 3: complete_driver_signup() inside DB transaction
  profilesDb[userId] = { id: userId, role: 'driver' }
  const unassigned = busesDb.find((b) => normalizeBusReg(b.reg_no) === normBus && b.driver_id === null)
  if (unassigned) {
    unassigned.driver_id = userId
    unassigned.reg_no = normBus
  } else {
    busesDb.push({ id: `bus_${busesDb.length + 1}`, reg_no: normBus, reg_no_normalized: normBus, driver_id: userId })
  }

  return { ok: true, userId, busRegNormalized: normBus }
}

describe('Task 8: Bus Normalization & Atomic Driver Sign-Up', () => {
  it('normalizes spaces, hyphens, and casing consistently', () => {
    expect(normalizeBusReg('KA 63 H 9686')).toBe('KA63H9686')
    expect(normalizeBusReg('ka-63-h-9686')).toBe('KA63H9686')
    expect(normalizeBusReg(' ka 63.h 9686 ')).toBe('KA63H9686')
    expect(isValidBusReg('KA 63 H 9686')).toBe(true)
    expect(isValidBusReg('12')).toBe(false)
  })

  it('masks driver names for bus conflict privacy', () => {
    expect(maskDriverName('Mahesh Kumar')).toBe('Ma****')
    expect(maskDriverName('Om')).toBe('Om****')
    expect(maskDriverName('')).toBe('An****')
  })

  it('atomic signup with wrong driver key creates ZERO auth user and ZERO profile', () => {
    const authUsers = []
    const profilesDb = {}
    const busesDb = []

    const res = simulateAtomicDriverSignup({
      email: 'driver1@example.com',
      driverKey: 'wrong-key',
      configuredKey: 'NWKRTC-2026',
      busRegNo: 'KA 63 H 9686',
      authUsers,
      profilesDb,
      busesDb,
    })

    expect(res.ok).toBe(false)
    expect(res.code).toBe('invalid_driver_key')
    expect(authUsers).toHaveLength(0)
    expect(Object.keys(profilesDb)).toHaveLength(0)
    expect(busesDb).toHaveLength(0)
  })

  it('atomic signup with valid key creates 1 driver and normalized bus', () => {
    const authUsers = []
    const profilesDb = {}
    const busesDb = []

    const res = simulateAtomicDriverSignup({
      email: 'driver1@example.com',
      driverKey: 'NWKRTC-2026',
      configuredKey: 'NWKRTC-2026',
      busRegNo: 'KA 63 H 9686',
      authUsers,
      profilesDb,
      busesDb,
    })

    expect(res.ok).toBe(true)
    expect(res.busRegNormalized).toBe('KA63H9686')
    expect(authUsers).toHaveLength(1)
    expect(profilesDb[res.userId].role).toBe('driver')
    expect(busesDb).toHaveLength(1)
    expect(busesDb[0].reg_no_normalized).toBe('KA63H9686')
  })

  it('prevents a second driver from registering the same bus even with spaces or lowercase', () => {
    const authUsers = [{ id: 'usr_1', email: 'driver1@example.com' }]
    const profilesDb = { usr_1: { id: 'usr_1', role: 'driver' } }
    const busesDb = [{ id: 'bus_1', reg_no: 'KA 63 H 9686', reg_no_normalized: 'KA63H9686', driver_id: 'usr_1' }]

    const res = simulateAtomicDriverSignup({
      email: 'driver2@example.com',
      driverKey: 'NWKRTC-2026',
      configuredKey: 'NWKRTC-2026',
      busRegNo: 'ka-63-h-9686',
      authUsers,
      profilesDb,
      busesDb,
    })

    expect(res.ok).toBe(false)
    expect(res.code).toBe('bus_taken')
    expect(authUsers).toHaveLength(1)
  })
})

describe('Task 7: Specific Auth Error Classification', () => {
  it('classifies invalid login credentials to password field with friendly key', () => {
    const res = classifyAuthError('Invalid login credentials')
    expect(res.field).toBe('password')
    expect(res.messageKey).toBe('auth.errors.invalid_credentials')
  })

  it('classifies duplicate email and unconfirmed email specifically', () => {
    expect(classifyAuthError('User already registered', 'signup').messageKey).toBe('auth.errors.email_exists')
    expect(classifyAuthError('Email not confirmed', 'signin').messageKey).toBe('auth.errors.email_not_confirmed')
  })

  it('classifies invalid driver key and bus taken conflicts', () => {
    const keyErr = classifyAuthError('invalid_driver_key', 'driver_signup')
    expect(keyErr.field).toBe('driverKey')
    expect(keyErr.messageKey).toBe('auth.errors.invalid_driver_key')

    const busErr = classifyAuthError('bus_taken', 'driver_signup')
    expect(busErr.field).toBe('busRegNo')
    expect(busErr.messageKey).toBe('auth.errors.bus_taken')
  })
})
