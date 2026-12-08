import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { ShieldAlert, Lock, AlertCircle, Eye, EyeOff } from 'lucide-react'
import { useAuthStore } from '@/store/authStore'
import LanguageToggle from '@/components/ui/LanguageToggle'
import Button from '@/components/ui/Button'
import RoadRibbon from '@/components/ui/RoadRibbon'

const MAX_ATTEMPTS = 3
const LOCKOUT_DURATION_MS = 60 * 1000

export default function AdminLoginPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { signIn, signOut } = useAuthStore()

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [errorMessage, setErrorMessage] = useState(null)
  const [errorField, setErrorField] = useState(null)
  const [loading, setLoading] = useState(false)
  const emailRef = useRef(null)
  const passwordRef = useRef(null)
  const [attempts, setAttempts] = useState(() => {
    return parseInt(sessionStorage.getItem('nb_admin_attempts') || '0', 10)
  })
  const [lockoutUntil, setLockoutUntil] = useState(() => {
    return parseInt(sessionStorage.getItem('nb_admin_lockout') || '0', 10)
  })
  const [remainingSeconds, setRemainingSeconds] = useState(0)

  // Countdown timer for lockout
  useEffect(() => {
    const updateCountdown = () => {
      const now = Date.now()
      if (lockoutUntil > now) {
        setRemainingSeconds(Math.ceil((lockoutUntil - now) / 1000))
      } else {
        setRemainingSeconds(0)
        if (lockoutUntil > 0) {
          setLockoutUntil(0)
          setAttempts(0)
          sessionStorage.removeItem('nb_admin_lockout')
          sessionStorage.removeItem('nb_admin_attempts')
        }
      }
    }

    updateCountdown()
    const timer = setInterval(updateCountdown, 1000)
    return () => clearInterval(timer)
  }, [lockoutUntil])

  const handleFailedAttempt = (customMessage = null, targetField = 'password') => {
    const newAttempts = attempts + 1
    setAttempts(newAttempts)
    sessionStorage.setItem('nb_admin_attempts', newAttempts.toString())
    setPassword('')
    setErrorField(targetField)

    if (newAttempts >= MAX_ATTEMPTS) {
      const lockUntil = Date.now() + LOCKOUT_DURATION_MS
      setLockoutUntil(lockUntil)
      sessionStorage.setItem('nb_admin_lockout', lockUntil.toString())
      setErrorMessage(t('auth.admin_locked_out', { seconds: 60 }))
    } else {
      const remaining = MAX_ATTEMPTS - newAttempts
      setErrorMessage(
        customMessage ||
          t('auth.admin_invalid_attempts', {
            count: remaining,
            defaultValue: `Incorrect email or password. ${remaining} attempt(s) remaining.`,
          })
      )
      setTimeout(() => {
        if (targetField === 'email') emailRef.current?.focus()
        else passwordRef.current?.focus()
      }, 0)
    }
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setErrorMessage(null)
    setErrorField(null)

    if (remainingSeconds > 0 || loading) {
      return
    }

    if (!email.trim()) {
      setErrorField('email')
      setErrorMessage(t('auth.errors.email_required', 'Please enter your email address.'))
      emailRef.current?.focus()
      return
    }

    if (!password) {
      setErrorField('password')
      setErrorMessage(t('auth.errors.password_required', 'Please enter your password.'))
      passwordRef.current?.focus()
      return
    }

    setLoading(true)
    const { profile, error } = await signIn(email.trim(), password)
    setLoading(false)

    if (error || !profile) {
      handleFailedAttempt(null, 'password')
      return
    }

    if (profile.role !== 'admin') {
      await signOut()
      handleFailedAttempt(
        t('auth.errors.admin_role_required', 'This account does not have administrator access.'),
        'email'
      )
      return
    }

    // Reset lockout counters on success
    sessionStorage.removeItem('nb_admin_attempts')
    sessionStorage.removeItem('nb_admin_lockout')

    navigate('/12345678/admin/dashboard')
  }

  const isLocked = remainingSeconds > 0

  return (
    <div className="min-h-screen bg-bg text-text flex flex-col justify-between transition-colors">
      {/* 1. Top Section: Signature Gradient with Logo on White Plate */}
      <div
        className="pt-10 pb-16 px-6 on-brand flex flex-col items-center justify-center relative overflow-hidden"
        style={{ background: 'var(--gradient-brand)', color: 'var(--on-brand)' }}
      >
        <div className="absolute top-4 right-4 z-10">
          <LanguageToggle />
        </div>

        {/* White rounded plate with logo-full */}
        <div
          className="rounded-[20px] p-4 shadow-float mb-4 flex items-center justify-center max-w-[200px]"
          style={{ backgroundColor: '#FFFFFF' }}
        >
          <img
            src="/brand/logo-full.png"
            alt="Nammooru Bus"
            className="w-36 h-auto object-contain"
          />
        </div>

        <div className="flex items-center gap-2 px-3 py-1 bg-white/15 rounded-pill text-xs font-bold mb-1">
          <ShieldAlert className="w-3.5 h-3.5 text-amber-500" />
          <span>Central Administration Control</span>
        </div>
        <p className="text-xs text-white/75 font-medium">
          Authorized transit administrators only
        </p>

        {/* Road ribbon at bottom of top section */}
        <RoadRibbon />
      </div>

      {/* 2. Bottom Section: Sheet Form */}
      <main className="flex-1 w-full max-w-md mx-auto -mt-8 relative z-10 px-4 pb-8">
        <div className="bg-surface p-6 rounded-[28px] border border-line shadow-soft space-y-4">
          <div className="space-y-1">
            <h2 className="font-heading font-extrabold text-xl text-text flex items-center gap-2">
              <Lock className="w-5 h-5 text-brand" />
              <span>{t('auth.admin_sign_in', 'Admin Sign In')}</span>
            </h2>
            <p className="text-xs text-muted">
              {t('auth.admin_sign_in_desc', 'Sign in with your administrator email and password')}
            </p>
          </div>

          {isLocked && (
            <div role="alert" className="p-3 bg-danger/10 border border-danger/20 rounded-input text-xs text-danger font-medium flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{t('auth.admin_locked_out', { seconds: remainingSeconds })}</span>
            </div>
          )}

          {errorMessage && !isLocked && (
            <div role="alert" className="p-3 bg-danger/10 border border-danger/20 rounded-input text-xs text-danger font-medium flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="space-y-3.5">
            <div>
              <label htmlFor="admin-email" className="block text-xs font-bold text-text mb-1">
                {t('auth.email_label')}
              </label>
              <input
                ref={emailRef}
                id="admin-email"
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value)
                  if (errorMessage) setErrorMessage(null)
                  if (errorField === 'email') setErrorField(null)
                }}
                placeholder={t('auth.email_placeholder')}
                required
                disabled={isLocked}
                aria-invalid={errorField === 'email'}
                className={`w-full h-12 px-3.5 bg-surface-2 border rounded-input text-sm text-text placeholder:text-muted focus:outline-none transition disabled:opacity-50 ${
                  errorField === 'email' ? 'border-danger focus:border-danger' : 'border-line focus:border-brand'
                }`}
              />
            </div>

            <div>
              <label htmlFor="admin-password" className="block text-xs font-bold text-text mb-1">
                {t('auth.password_label')}
              </label>
              <div className="relative">
                <input
                  ref={passwordRef}
                  id="admin-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value)
                    if (errorMessage) setErrorMessage(null)
                    if (errorField === 'password') setErrorField(null)
                  }}
                  placeholder={t('auth.password_placeholder', 'Password')}
                  required
                  disabled={isLocked}
                  aria-invalid={errorField === 'password'}
                  className={`w-full h-12 px-3.5 pr-11 bg-surface-2 border rounded-input text-sm text-text placeholder:text-muted focus:outline-none transition disabled:opacity-50 ${
                    errorField === 'password' ? 'border-danger focus:border-danger' : 'border-line focus:border-brand'
                  }`}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted hover:text-text transition p-1"
                  aria-label={showPassword ? t('auth.hide_password', 'Hide password') : t('auth.show_password', 'Show password')}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <Button
              type="submit"
              variant="primary"
              size="lg"
              disabled={isLocked || loading}
              className="w-full mt-2 flex items-center justify-center gap-2"
            >
              {loading && <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />}
              <span>
                {loading
                  ? t('auth.signing_in', 'Signing in...')
                  : isLocked
                    ? t('auth.locked_seconds', { seconds: remainingSeconds, defaultValue: `Locked (${remainingSeconds}s)` })
                    : t('auth.login_action')}
              </span>
            </Button>
          </form>
        </div>
      </main>

      <footer className="text-center text-xs text-muted py-3">
        Nammooru Bus &bull; Protected System
      </footer>
    </div>
  )
}
