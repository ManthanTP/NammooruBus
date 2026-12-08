import { useState, useRef } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { Bus, Mail, Lock, Eye, EyeOff, AlertCircle, ArrowLeft } from 'lucide-react'
import { useAuthStore } from '@/store/authStore'
import { useToastStore } from '@/components/ui/Toast'
import { classifyAuthError } from '@/lib/authErrors'
import Button from '@/components/ui/Button'
import LanguageToggle from '@/components/ui/LanguageToggle'

export default function DriverSignInPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { user, profile, initialized, signIn, signOut } = useAuthStore()
  const addToast = useToastStore((s) => s.addToast)

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [errorMsg, setErrorMsg] = useState(null)
  const [errorField, setErrorField] = useState(null)

  const emailRef = useRef(null)
  const passwordRef = useRef(null)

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
      if (field === 'email') emailRef.current?.focus()
      else passwordRef.current?.focus()
    }, 0)
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (submitting) return

    setErrorMsg(null)
    setErrorField(null)

    const cleanEmail = email.trim()
    if (!cleanEmail) {
      setErrorField('email')
      setErrorMsg(t('auth.errors.email_required', 'Please enter your email address.'))
      focusField('email')
      return
    }
    if (!password) {
      setErrorField('password')
      setErrorMsg(t('auth.errors.password_required', 'Please enter your password.'))
      focusField('password')
      return
    }

    setSubmitting(true)
    try {
      const { profile: loggedProfile, error } = await signIn(cleanEmail, password)
      if (error || !loggedProfile) {
        const mapped = classifyAuthError(error, 'signin')
        setPassword('')
        setErrorField(mapped.field === 'email' ? 'email' : 'password')
        setErrorMsg(t(mapped.messageKey, mapped.defaultMessage))
        focusField(mapped.field === 'email' ? 'email' : 'password')
        return
      }

      if (loggedProfile.role === 'passenger') {
        await signOut()
        setPassword('')
        setErrorField('email')
        setErrorMsg(
          t(
            'auth.errors.passenger_cannot_driver_signin',
            'This is a passenger account. Sign in on the passenger page or register a driver account.'
          )
        )
        focusField('email')
        return
      }

      addToast(t('auth.login_success', 'Welcome back!'), 'success')
      if (loggedProfile.role === 'admin') {
        navigate('/12345678/admin/dashboard', { replace: true })
      } else {
        navigate('/driver', { replace: true })
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="min-h-screen bg-bg text-text flex flex-col justify-between">
      <div
        className="pt-8 pb-12 px-5 text-white"
        style={{ background: 'linear-gradient(135deg, #00136E 0%, #050F45 65%, #0B1450 100%)' }}
      >
        <div className="max-w-md mx-auto flex items-center justify-between mb-4">
          <Link to="/" className="inline-flex items-center gap-1.5 text-xs font-bold text-white/90 hover:text-white">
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
              {t('auth.driver_signin_title', 'Driver sign in')}
            </h1>
          </div>
        </div>
      </div>

      <main className="flex-1 w-full max-w-md mx-auto -mt-6 px-4 pb-8 relative z-10">
        <div className="bg-surface p-6 rounded-[24px] border border-line shadow-soft space-y-4">
          {errorMsg && (
            <div
              role="alert"
              className="p-3 bg-danger/10 border border-danger/30 rounded-[12px] text-xs text-danger font-semibold flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="space-y-3.5">
            <div>
              <label htmlFor="drv-in-email" className="block text-xs font-bold text-text mb-1">
                {t('auth.email_label', 'Email')}
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  ref={emailRef}
                  id="drv-in-email"
                  type="email"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value)
                    if (errorMsg) setErrorMsg(null)
                    if (errorField === 'email') setErrorField(null)
                  }}
                  placeholder={t('auth.email_placeholder', 'driver@example.com')}
                  required
                  aria-invalid={errorField === 'email'}
                  className={`w-full h-12 pl-10 pr-3.5 bg-surface-2 border rounded-input text-sm text-text placeholder:text-muted focus:outline-none transition ${
                    errorField === 'email' ? 'border-danger focus:border-danger' : 'border-line focus:border-brand'
                  }`}
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="drv-in-password" className="block text-xs font-bold text-text">
                  {t('auth.password_label', 'Password')}
                </label>
                <Link to="/forgot-password" className="text-[11px] font-bold text-brand hover:underline">
                  {t('auth.forgot_password', 'Forgot password?')}
                </Link>
              </div>
              <div className="relative">
                <Lock className="w-4 h-4 text-muted absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  ref={passwordRef}
                  id="drv-in-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value)
                    if (errorMsg) setErrorMsg(null)
                    if (errorField === 'password') setErrorField(null)
                  }}
                  placeholder={t('auth.password_placeholder', 'Password')}
                  required
                  aria-invalid={errorField === 'password'}
                  className={`w-full h-12 pl-10 pr-11 bg-surface-2 border rounded-input text-sm text-text placeholder:text-muted focus:outline-none transition ${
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

            <Button
              type="submit"
              variant="primary"
              size="lg"
              disabled={submitting}
              className="w-full mt-2 flex items-center justify-center gap-2"
            >
              {submitting && (
                <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
              )}
              <span>
                {submitting ? t('auth.signing_in', 'Signing in...') : t('auth.driver_signin_submit', 'Sign in as driver')}
              </span>
            </Button>
          </form>

          <div className="pt-3 border-t border-line flex flex-col items-center gap-2 text-xs text-muted">
            <p>
              {t('auth.new_driver_question', 'New driver?')}{' '}
              <Link to="/driver/signup" className="font-bold text-brand hover:underline">
                {t('auth.driver_signup_title', 'Driver sign up')}
              </Link>
            </p>
            <p>
              {t('auth.not_a_driver', 'Not a driver?')}{' '}
              <Link to="/login" className="font-bold text-text hover:underline">
                {t('auth.passenger_signin_link', 'Passenger sign in')}
              </Link>
            </p>
          </div>
        </div>
      </main>
    </div>
  )
}
