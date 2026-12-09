import { useState, useEffect, useRef } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import {
  Bus,
  KeyRound,
  UserCheck,
  Mail,
  Phone,
  Lock,
  Eye,
  EyeOff,
  AlertCircle,
  CheckCircle2,
  LogOut,
  ShieldCheck,
  ArrowLeft,
} from 'lucide-react'
import { useAuthStore } from '@/store/authStore'
import { useDataStore } from '@/store/dataStore'
import { useToastStore } from '@/components/ui/Toast'
import { classifyAuthError } from '@/lib/authErrors'
import { normalizeBusReg, isValidBusReg } from '@/lib/busNumber'
import { localName } from '@/lib/formatters'
import { useKeyLockout } from '@/lib/keyLockout'
import Button from '@/components/ui/Button'
import LanguageToggle from '@/components/ui/LanguageToggle'
import KeyLockNotice from '@/components/ui/KeyLockNotice'

export default function DriverSignUpPage() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const {
    user,
    profile,
    initialized,
    signUp,
    signOut,
    verifyDriverSignupPrereqs,
    completeDriverSignup,
    rollbackDriverSignup,
    checkBusAvailability,
  } = useAuthStore()
  const { routes, initData } = useDataStore()
  const addToast = useToastStore((s) => s.addToast)

  const [fullName, setFullName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [password, setPassword] = useState('')
  const [driverKey, setDriverKey] = useState('')
  const [busRegNo, setBusRegNo] = useState('')
  const [routeId, setRouteId] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showDriverKey, setShowDriverKey] = useState(false)

  const [busStatus, setBusStatus] = useState(null) // null | { status: 'checking'|'free'|'unassigned'|'taken'|'invalid', ... }
  const [submitting, setSubmitting] = useState(false)
  const [errorMsg, setErrorMsg] = useState(null)
  const [errorField, setErrorField] = useState(null)
  const [verificationSent, setVerificationSent] = useState(false)

  const fullNameRef = useRef(null)
  const emailRef = useRef(null)
  const phoneRef = useRef(null)
  const passwordRef = useRef(null)
  const driverKeyRef = useRef(null)
  const busRegRef = useRef(null)

  const keyLock = useKeyLockout('driver', email)

  useEffect(() => {
    if (!routes || routes.length === 0) {
      initData?.().catch(() => {})
    }
  }, [routes?.length, initData])

  // Debounced live bus availability check
  useEffect(() => {
    const norm = normalizeBusReg(busRegNo)
    if (!norm || norm.length < 4) {
      setBusStatus(null)
      return undefined
    }

    setBusStatus({ status: 'checking', normalized: norm })
    const timer = setTimeout(async () => {
      const res = await checkBusAvailability(norm)
      setBusStatus(res)
    }, 350)

    return () => clearTimeout(timer)
  }, [busRegNo, checkBusAvailability])

  if (!initialized) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-bg">
        <div className="w-8 h-8 border-4 border-brand border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }

  if (user && profile?.role === 'driver') {
    return <Navigate to="/driver" replace />
  }

  if (user && profile?.role === 'admin') {
    return <Navigate to="/12345678/admin/dashboard" replace />
  }

  const focusField = (field) => {
    setTimeout(() => {
      if (field === 'fullName') fullNameRef.current?.focus()
      else if (field === 'email') emailRef.current?.focus()
      else if (field === 'phone') phoneRef.current?.focus()
      else if (field === 'password') passwordRef.current?.focus()
      else if (field === 'driverKey') driverKeyRef.current?.focus()
      else if (field === 'busRegNo') busRegRef.current?.focus()
    }, 0)
  }

  const clearErrorOnEdit = (field) => {
    if (errorMsg) setErrorMsg(null)
    if (errorField === field) setErrorField(null)
  }

  const handleSignOutPassenger = async () => {
    await signOut()
    addToast(t('auth.signed_out', 'Signed out'), 'success')
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (submitting) return

    setErrorMsg(null)
    setErrorField(null)

    const cleanName = fullName.trim()
    const cleanEmail = email.trim()
    const cleanPhone = phone.trim()
    const cleanKey = driverKey.trim()
    const normBus = normalizeBusReg(busRegNo)

    if (!cleanName) {
      setErrorField('fullName')
      setErrorMsg(t('auth.errors.name_required', 'Please enter your full name.'))
      focusField('fullName')
      return
    }
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setErrorField('email')
      setErrorMsg(t('auth.errors.invalid_email', 'Enter a valid email address.'))
      focusField('email')
      return
    }
    if (!cleanPhone || cleanPhone.replace(/\D/g, '').length < 10) {
      setErrorField('phone')
      setErrorMsg(t('auth.errors.phone_required', 'Enter a valid 10-digit phone number.'))
      focusField('phone')
      return
    }
    if (password.length < 6) {
      setErrorField('password')
      setErrorMsg(t('auth.errors.weak_password', 'Password must be at least 6 characters long.'))
      focusField('password')
      return
    }
    if (!cleanKey) {
      setErrorField('driverKey')
      setErrorMsg(t('auth.errors.driver_key_required', 'Enter your driver registration key.'))
      focusField('driverKey')
      return
    }
    if (!isValidBusReg(normBus)) {
      setErrorField('busRegNo')
      setErrorMsg(t('auth.errors.bus_reg_invalid', 'Enter a valid bus registration number (e.g. KA25F1234).'))
      focusField('busRegNo')
      return
    }
    if (busStatus?.status === 'taken') {
      setErrorField('busRegNo')
      setErrorMsg(
        t('auth.errors.bus_taken_masked', {
          driver: busStatus.masked_driver || 'another driver',
          defaultValue: `This bus is already assigned to ${busStatus.masked_driver || 'another driver'}.`,
        })
      )
      focusField('busRegNo')
      return
    }

    setSubmitting(true)
    try {
      // Step 1: Verify driver key & bus uniqueness BEFORE calling Supabase auth.signUp()
      const precheck = await verifyDriverSignupPrereqs({
        email: cleanEmail,
        driverKey: cleanKey,
        busRegNo: normBus,
        routeId: routeId || null,
        fullName: cleanName,
        phone: cleanPhone,
      })

      if (!precheck?.ok || !precheck?.token) {
        if (precheck?.code === 'invalid_driver_key' || precheck?.code === 'locked') {
          keyLock.applyServerResult(precheck)
          setDriverKey('')
          setErrorField('driverKey')
          if (!precheck.locked && precheck.remaining_attempts === undefined) {
            const mapped = classifyAuthError(precheck?.code || precheck?.error, 'driver_signup')
            setErrorMsg(t(mapped.messageKey, mapped.defaultMessage))
          } else {
            setErrorMsg(null)
          }
          focusField('driverKey')
          return
        }
        const mapped = classifyAuthError(precheck?.code || precheck?.error, 'driver_signup')
        setErrorField(mapped.field)
        setErrorMsg(t(mapped.messageKey, mapped.defaultMessage))
        focusField(mapped.field)
        return
      }
      keyLock.applyServerResult({ ok: true })

      // Step 2: Create Supabase auth user WITHOUT triggering PublicRoute passenger redirect mid-flight
      const { data: signUpData, error: signUpErr } = await signUp(
        cleanEmail,
        password,
        cleanName,
        i18n.language,
        {
          signupIntent: 'driver',
          phone: cleanPhone,
          skipStoreUpdate: true,
        }
      )

      if (signUpErr) {
        const mapped = classifyAuthError(signUpErr, 'driver_signup')
        if (mapped.field === 'password') setPassword('')
        setErrorField(mapped.field)
        setErrorMsg(t(mapped.messageKey, mapped.defaultMessage))
        focusField(mapped.field)
        return
      }

      // Step 3: Atomically promote to driver & bind normalized bus registration
      const completion = await completeDriverSignup({
        token: precheck.token,
        phone: cleanPhone,
        fullName: cleanName,
        userId: signUpData?.user?.id || null,
        session: signUpData?.session || null,
        user: signUpData?.user || null,
        preferredLang: i18n.language,
      })

      if (!completion?.ok) {
        await rollbackDriverSignup(precheck.token, signUpData?.user?.id || null)
        const mapped = classifyAuthError(completion?.error, 'driver_signup')
        setErrorField(mapped.field)
        setErrorMsg(t(mapped.messageKey, mapped.defaultMessage))
        focusField(mapped.field)
        return
      }

      if (!signUpData?.session) {
        setVerificationSent(true)
        addToast(
          t('auth.driver_signup_verify_email', 'Driver account created! Confirm your email, then sign in.'),
          'success'
        )
        return
      }

      addToast(t('auth.driver_signup_success', 'Welcome aboard! Your driver account is ready.'), 'success')
      navigate('/driver', { replace: true })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="min-h-screen bg-bg text-text flex flex-col justify-between">
      {/* Top Banner — Distinct Driver Portal Theme */}
      <div
        className="pt-8 pb-12 px-5 text-white relative overflow-hidden"
        style={{ background: 'linear-gradient(135deg, #00136E 0%, #050F45 65%, #0B1450 100%)' }}
      >
        <div className="max-w-md mx-auto flex items-center justify-between mb-4">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-xs font-bold text-white/90 hover:text-white"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>{t('common.back', 'Back')}</span>
          </Link>
          <LanguageToggle />
        </div>

        <div className="max-w-md mx-auto flex items-center gap-3">
          <div className="w-12 h-12 rounded-[16px] bg-amber-500 on-amber flex items-center justify-center shrink-0 shadow-card">
            <Bus className="w-6 h-6" />
          </div>
          <div>
            <span className="inline-block text-[10px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-500 on-amber mb-1">
              {t('auth.driver_portal_badge', 'Drivers Portal')}
            </span>
            <h1 className="font-heading font-extrabold text-2xl text-white">
              {t('auth.driver_signup_title', 'Driver sign up')}
            </h1>
          </div>
        </div>
      </div>

      {/* Main Sheet */}
      <main className="flex-1 w-full max-w-md mx-auto -mt-6 px-4 pb-8 relative z-10">
        {user && profile?.role === 'passenger' ? (
          <div className="bg-surface p-6 rounded-[24px] border border-line shadow-soft space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-full bg-amber-soft text-amber-text flex items-center justify-center shrink-0">
                <AlertCircle className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h2 className="font-heading font-bold text-base text-text">
                  {t('auth.signed_in_passenger_title', 'Passenger session active')}
                </h2>
                <p className="text-xs text-muted leading-relaxed">
                  {t(
                    'auth.signed_in_as_passenger_msg',
                    'You are signed in as a passenger. Sign out to create a driver account.'
                  )}
                </p>
              </div>
            </div>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="primary"
                onClick={handleSignOutPassenger}
                className="flex-1 flex items-center justify-center gap-2"
              >
                <LogOut className="w-4 h-4" />
                <span>{t('auth.sign_out_btn', 'Sign out')}</span>
              </Button>
              <Link
                to="/explore"
                className="px-4 h-11 rounded-full border border-line bg-surface-2 text-xs font-bold text-text flex items-center justify-center"
              >
                {t('nav.explore', 'Explore')}
              </Link>
            </div>
          </div>
        ) : verificationSent ? (
          <div className="bg-surface p-6 rounded-[24px] border border-line shadow-soft space-y-4 text-center">
            <CheckCircle2 className="w-12 h-12 text-success mx-auto" />
            <h2 className="font-heading font-extrabold text-lg text-text">
              {t('auth.check_email_title', 'Check your email')}
            </h2>
            <p className="text-xs text-muted">
              {t(
                'auth.driver_verify_email_desc',
                'Your driver profile and bus registration are saved. Confirm the link sent to {{email}}, then sign in to your Driver Console.',
                { email }
              )}
            </p>
            <Link
              to="/driver/signin"
              className="inline-flex items-center justify-center w-full h-11 rounded-full bg-brand text-white font-bold text-sm"
            >
              {t('auth.driver_signin_title', 'Driver sign in')}
            </Link>
          </div>
        ) : (
          <div className="bg-surface p-5 sm:p-6 rounded-[24px] border border-line shadow-soft space-y-4">
            <div className="p-3 bg-amber-soft border border-amber-500/30 rounded-[14px] flex items-start gap-2.5 text-xs text-amber-text font-medium">
              <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                {t(
                  'auth.driver_key_admin_note',
                  'Ask your transport administrator for the driver registration key before signing up.'
                )}
              </span>
            </div>

            <KeyLockNotice
              isLocked={keyLock.isLocked}
              remainingSeconds={keyLock.remainingSeconds}
              wrongAttemptMessage={keyLock.wrongAttemptMessage}
              remainingAttempts={keyLock.remainingAttempts}
            />

            {errorMsg && !keyLock.isLocked && (
              <div
                role="alert"
                className="p-3 bg-danger/10 border border-danger/30 rounded-[12px] text-xs text-danger font-semibold flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} noValidate className="space-y-3.5">
              {/* Full Name */}
              <div>
                <label htmlFor="drv-name" className="block text-xs font-bold text-text mb-1">
                  {t('auth.name_label', 'Full Name')}
                </label>
                <div className="relative">
                  <UserCheck className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    ref={fullNameRef}
                    id="drv-name"
                    type="text"
                    value={fullName}
                    onChange={(e) => {
                      setFullName(e.target.value)
                      clearErrorOnEdit('fullName')
                    }}
                    placeholder={t('auth.name_placeholder', 'Ramesh Kulkarni')}
                    required
                    aria-invalid={errorField === 'fullName'}
                    className={`w-full h-11 pl-10 pr-3.5 bg-surface-2 border rounded-input text-sm text-text placeholder:text-muted focus:outline-none transition ${
                      errorField === 'fullName' ? 'border-danger focus:border-danger' : 'border-line focus:border-brand'
                    }`}
                  />
                </div>
              </div>

              {/* Email */}
              <div>
                <label htmlFor="drv-email" className="block text-xs font-bold text-text mb-1">
                  {t('auth.email_label', 'Email')}
                </label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    ref={emailRef}
                    id="drv-email"
                    type="email"
                    value={email}
                    onChange={(e) => {
                      setEmail(e.target.value)
                      clearErrorOnEdit('email')
                    }}
                    placeholder={t('auth.email_placeholder', 'driver@example.com')}
                    required
                    aria-invalid={errorField === 'email'}
                    className={`w-full h-11 pl-10 pr-3.5 bg-surface-2 border rounded-input text-sm text-text placeholder:text-muted focus:outline-none transition ${
                      errorField === 'email' ? 'border-danger focus:border-danger' : 'border-line focus:border-brand'
                    }`}
                  />
                </div>
              </div>

              {/* Phone */}
              <div>
                <label htmlFor="drv-phone" className="block text-xs font-bold text-text mb-1">
                  {t('auth.phone_label', 'Mobile Number')}
                </label>
                <div className="relative">
                  <Phone className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    ref={phoneRef}
                    id="drv-phone"
                    type="tel"
                    value={phone}
                    onChange={(e) => {
                      setPhone(e.target.value)
                      clearErrorOnEdit('phone')
                    }}
                    placeholder="9876543210"
                    required
                    aria-invalid={errorField === 'phone'}
                    className={`w-full h-11 pl-10 pr-3.5 bg-surface-2 border rounded-input text-sm text-text placeholder:text-muted focus:outline-none transition ${
                      errorField === 'phone' ? 'border-danger focus:border-danger' : 'border-line focus:border-brand'
                    }`}
                  />
                </div>
              </div>

              {/* Password */}
              <div>
                <label htmlFor="drv-password" className="block text-xs font-bold text-text mb-1">
                  {t('auth.password_label', 'Password')}
                </label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    ref={passwordRef}
                    id="drv-password"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value)
                      clearErrorOnEdit('password')
                    }}
                    placeholder={t('auth.password_min_placeholder', 'Minimum 6 characters')}
                    required
                    aria-invalid={errorField === 'password'}
                    className={`w-full h-11 pl-10 pr-10 bg-surface-2 border rounded-input text-sm text-text placeholder:text-muted focus:outline-none transition ${
                      errorField === 'password' ? 'border-danger focus:border-danger' : 'border-line focus:border-brand'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? t('auth.hide_password', 'Hide password') : t('auth.show_password', 'Show password')}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted hover:text-text p-1"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* Driver Key */}
              <div>
                <label htmlFor="drv-key" className="block text-xs font-bold text-text mb-1">
                  {t('auth.driver_key_label', 'Driver Registration Key')}
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    ref={driverKeyRef}
                    id="drv-key"
                    type={showDriverKey ? 'text' : 'password'}
                    value={driverKey}
                    onChange={(e) => {
                      setDriverKey(e.target.value)
                      clearErrorOnEdit('driverKey')
                    }}
                    placeholder={t('auth.driver_key_placeholder', 'Enter key provided by admin')}
                    required
                    disabled={keyLock.isLocked || submitting}
                    aria-invalid={errorField === 'driverKey' || keyLock.isLocked}
                    className={`w-full h-11 pl-10 pr-10 bg-surface-2 border rounded-input text-sm text-text placeholder:text-muted focus:outline-none transition disabled:opacity-50 ${
                      errorField === 'driverKey' || keyLock.isLocked ? 'border-danger focus:border-danger' : 'border-line focus:border-brand'
                    }`}
                  />
                  <button
                    type="button"
                    onClick={() => setShowDriverKey((v) => !v)}
                    aria-label={showDriverKey ? t('auth.hide_key', 'Hide key') : t('auth.show_key', 'Show key')}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted hover:text-text p-1"
                  >
                    {showDriverKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* Bus Registration Number with debounced check */}
              <div>
                <label htmlFor="drv-bus-reg" className="block text-xs font-bold text-text mb-1">
                  {t('auth.bus_reg_label', 'Bus Registration Number')}
                </label>
                <div className="relative">
                  <Bus className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    ref={busRegRef}
                    id="drv-bus-reg"
                    type="text"
                    value={busRegNo}
                    onChange={(e) => {
                      setBusRegNo(e.target.value.toUpperCase())
                      clearErrorOnEdit('busRegNo')
                    }}
                    placeholder="KA 63 H 9686"
                    required
                    aria-invalid={errorField === 'busRegNo' || busStatus?.status === 'taken'}
                    className={`w-full h-11 pl-10 pr-3.5 bg-surface-2 border rounded-input text-sm font-mono uppercase text-text placeholder:text-muted focus:outline-none transition ${
                      errorField === 'busRegNo' || busStatus?.status === 'taken'
                        ? 'border-danger focus:border-danger'
                        : 'border-line focus:border-brand'
                    }`}
                  />
                </div>
                {busStatus && (
                  <div className="mt-1.5 text-[11px] font-semibold">
                    {busStatus.status === 'checking' && (
                      <span className="text-muted">{t('auth.bus_checking', 'Checking availability...')}</span>
                    )}
                    {busStatus.status === 'free' && (
                      <span className="text-success flex items-center gap-1">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{t('auth.bus_available', 'Available')} ({busStatus.normalized})</span>
                      </span>
                    )}
                    {busStatus.status === 'unassigned' && (
                      <div className="p-2 bg-amber-soft border border-amber-500/30 rounded-[10px] flex items-center justify-between gap-2 text-amber-text">
                        <span>
                          {t('auth.bus_unassigned_found', 'Unassigned bus {{reg}} exists', {
                            reg: busStatus.bus?.reg_no || busStatus.normalized,
                          })}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            if (busStatus.bus?.reg_no) setBusRegNo(busStatus.bus.reg_no)
                            if (busStatus.bus?.route_id) setRouteId(busStatus.bus.route_id)
                          }}
                          className="px-2 py-0.5 rounded-full bg-brand text-white text-[10px] font-bold shrink-0"
                        >
                          {t('auth.select_this_bus', 'Select this bus')}
                        </button>
                      </div>
                    )}
                    {busStatus.status === 'taken' && (
                      <span className="text-danger flex items-center gap-1">
                        <AlertCircle className="w-3.5 h-3.5" />
                        <span>
                          {t('auth.bus_taken_by', 'Assigned to {{driver}}', {
                            driver: busStatus.masked_driver || 'another driver',
                          })}
                        </span>
                      </span>
                    )}
                  </div>
                )}
              </div>

              {/* Optional Assigned Route */}
              <div>
                <label htmlFor="drv-route" className="block text-xs font-bold text-text mb-1">
                  {t('auth.assigned_route_optional', 'Primary Route (optional)')}
                </label>
                <select
                  id="drv-route"
                  value={routeId}
                  onChange={(e) => setRouteId(e.target.value)}
                  className="w-full h-11 px-3 bg-surface-2 border border-line rounded-input text-sm text-text focus:outline-none focus:border-brand"
                >
                  <option value="">{t('auth.choose_route_later', 'Choose route when starting trip')}</option>
                  {(routes || []).map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.code} — {localName(r, i18n.language)}
                    </option>
                  ))}
                </select>
              </div>

              <Button
                type="submit"
                variant="primary"
                size="lg"
                disabled={submitting || keyLock.isLocked || busStatus?.status === 'taken'}
                className="w-full mt-2 flex items-center justify-center gap-2"
              >
                {submitting && (
                  <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                )}
                <span>
                  {submitting
                    ? t('auth.creating_driver_account', 'Verifying & creating driver account...')
                    : keyLock.isLocked
                      ? t('auth.locked_countdown_btn', { time: keyLock.formattedCountdown, defaultValue: `Locked (${keyLock.formattedCountdown})` })
                      : t('auth.driver_signup_submit', 'Create driver account')}
                </span>
              </Button>
            </form>

            <div className="pt-3 border-t border-line flex flex-col items-center gap-2 text-xs text-muted">
              <p>
                {t('auth.already_driver', 'Already registered as a driver?')}{' '}
                <Link to="/driver/signin" className="font-bold text-brand hover:underline">
                  {t('auth.driver_signin_link', 'Driver sign in')}
                </Link>
              </p>
              <p>
                {t('auth.not_a_driver', 'Not a driver?')}{' '}
                <Link to="/signup" className="font-bold text-text hover:underline">
                  {t('auth.signup_as_passenger', 'Sign up as a passenger')}
                </Link>
              </p>
            </div>
          </div>
        )}
      </main>
    </div>
  )
}
