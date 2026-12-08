import { useState, useEffect, useRef } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { AlertCircle, Eye, EyeOff } from 'lucide-react'
import { useAuthStore } from '@/store/authStore'
import { classifyAuthError } from '@/lib/authErrors'
import LanguageToggle from '@/components/ui/LanguageToggle'
import RoadRibbon from '@/components/ui/RoadRibbon'
import AuthSwitch from '@/components/ui/AuthSwitch'
import { toast } from '@/components/ui/Toast'
import { setStatusBarTheme, hapticError } from '@/lib/platform'
import { appStorage } from '@/lib/storage'

export default function RegisterPage() {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const { signUp } = useAuthStore()

  const [fullName, setFullName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [formError, setFormError] = useState(null)
  const [errorField, setErrorField] = useState(null)
  const [submitting, setSubmitting] = useState(false)

  const nameRef = useRef(null)
  const emailRef = useRef(null)
  const passwordRef = useRef(null)

  useEffect(() => {
    setStatusBarTheme('brand')
  }, [])

  const focusField = (field) => {
    setTimeout(() => {
      if (field === 'fullName') nameRef.current?.focus()
      else if (field === 'email') emailRef.current?.focus()
      else if (field === 'password') passwordRef.current?.focus()
    }, 0)
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (submitting) return
    setFormError(null)
    setErrorField(null)

    if (!fullName.trim()) {
      const err = t('auth.errors.name_required', 'Please enter your full name.')
      setFormError(err)
      setErrorField('fullName')
      hapticError()
      focusField('fullName')
      return
    }

    if (!email.trim() || !email.includes('@')) {
      const err = t('auth.errors.invalid_email', 'Enter a valid email address.')
      setFormError(err)
      setErrorField('email')
      hapticError()
      focusField('email')
      return
    }

    if (password.length < 6) {
      const err = t('auth.errors.weak_password', 'Password must be at least 6 characters long.')
      setFormError(err)
      setErrorField('password')
      hapticError()
      focusField('password')
      return
    }

    setSubmitting(true)
    try {
      const { error } = await signUp(email.trim(), password, fullName.trim(), i18n.language || 'en', {
        signupIntent: 'passenger',
      })

      if (error) {
        const mapped = classifyAuthError(error, 'signup')
        const errorMsg = t(mapped.messageKey, mapped.defaultMessage)
        setFormError(errorMsg)
        setErrorField(mapped.field)
        setPassword('')
        toast.error(errorMsg)
        hapticError()
        setSubmitting(false)
        focusField(mapped.field)
        return
      }

      appStorage.setItem('nb-onboarded', 'true')
      appStorage.removeItem('nb_onboarding_step')
      navigate('/explore')
    } catch (err) {
      const mapped = classifyAuthError(err, 'signup')
      const errorMsg = t(mapped.messageKey, mapped.defaultMessage)
      setFormError(errorMsg)
      setErrorField(mapped.field)
      setPassword('')
      toast.error(errorMsg)
      hapticError()
      setSubmitting(false)
      focusField(mapped.field)
    }
  }

  return (
    <div className="min-h-screen bg-bg flex flex-col justify-between font-body text-ink-950 transition-colors">
      {/* 1. Top Half: Signature Gradient with logo-full */}
      <div
        className="pb-16 px-6 on-brand flex flex-col items-center justify-center relative overflow-hidden shrink-0"
        style={{
          paddingTop: 'calc(2.5rem + var(--safe-top, 0px))',
          background: 'var(--gradient-brand)',
          color: 'var(--on-brand)',
        }}
      >
        <div
          className="absolute right-4 z-10"
          style={{ top: 'calc(1rem + var(--safe-top, 0px))' }}
        >
          <LanguageToggle />
        </div>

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

        <h1 className="font-heading font-extrabold text-2xl tracking-tight text-white">
          {t('app.title', 'Nammooru Bus')}
        </h1>
        <p className="text-xs text-white/75 font-medium mt-1">
          {t('app.tagline')}
        </p>

        <RoadRibbon />
      </div>

      {/* 2. Bottom Half: Passenger Sign-Up Form Card */}
      <main className="flex-1 w-full max-w-md mx-auto -mt-8 relative z-10 px-4 pb-8">
        <div className="bg-surface p-6 rounded-[28px] border border-line shadow-soft space-y-4">
          <div className="space-y-1">
            <h2 className="font-heading font-extrabold text-xl sm:text-2xl text-ink-950">
              {t('auth.register')}
            </h2>
            <p className="text-xs text-muted">
              {t('auth.passenger_signup_subtitle', 'Create a passenger account to track buses and save trips')}
            </p>
          </div>

          {formError && (
            <div
              role="alert"
              className="p-3.5 bg-danger/10 border border-danger/30 rounded-[16px] text-xs text-danger font-semibold flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="space-y-3.5">
            <div>
              <label htmlFor="reg-name" className="block text-xs font-bold text-ink-950 mb-1.5 font-heading">
                {t('auth.name_label')}
              </label>
              <input
                ref={nameRef}
                id="reg-name"
                type="text"
                value={fullName}
                onChange={(e) => {
                  setFullName(e.target.value)
                  if (formError) setFormError(null)
                  if (errorField === 'fullName') setErrorField(null)
                }}
                placeholder={t('auth.name_placeholder') || 'Basavaraj'}
                required
                disabled={submitting}
                aria-invalid={errorField === 'fullName'}
                className={`w-full h-14 px-4 bg-sky-50 dark:bg-surface-2 border rounded-[12px] text-sm text-ink-950 placeholder:text-muted focus:outline-none transition disabled:opacity-50 ${
                  errorField === 'fullName' ? 'border-danger focus:border-danger' : 'border-line focus:border-cobalt-500'
                }`}
              />
            </div>

            <div>
              <label htmlFor="reg-email" className="block text-xs font-bold text-ink-950 mb-1.5 font-heading">
                {t('auth.email_label')}
              </label>
              <input
                ref={emailRef}
                id="reg-email"
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value)
                  if (formError) setFormError(null)
                  if (errorField === 'email') setErrorField(null)
                }}
                placeholder={t('auth.email_placeholder') || 'name@example.com'}
                required
                disabled={submitting}
                aria-invalid={errorField === 'email'}
                className={`w-full h-14 px-4 bg-sky-50 dark:bg-surface-2 border rounded-[12px] text-sm text-ink-950 placeholder:text-muted focus:outline-none transition disabled:opacity-50 ${
                  errorField === 'email' ? 'border-danger focus:border-danger' : 'border-line focus:border-cobalt-500'
                }`}
              />
            </div>

            <div>
              <label htmlFor="reg-password" className="block text-xs font-bold text-ink-950 mb-1.5 font-heading">
                {t('auth.password_label')}
              </label>
              <div className="relative">
                <input
                  ref={passwordRef}
                  id="reg-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value)
                    if (formError) setFormError(null)
                    if (errorField === 'password') setErrorField(null)
                  }}
                  placeholder={t('auth.password_placeholder')}
                  required
                  minLength={6}
                  disabled={submitting}
                  aria-invalid={errorField === 'password'}
                  className={`w-full h-14 px-4 pr-11 bg-sky-50 dark:bg-surface-2 border rounded-[12px] text-sm text-ink-950 placeholder:text-muted focus:outline-none transition disabled:opacity-50 ${
                    errorField === 'password' ? 'border-danger focus:border-danger' : 'border-line focus:border-cobalt-500'
                  }`}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3.5 top-1/2 -translate-y-1/2 text-muted hover:text-ink-950 p-1"
                  aria-label={showPassword ? t('auth.hide_password', 'Hide password') : t('auth.show_password', 'Show password')}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <p className="text-[11px] text-muted mt-1">
                {t('auth.password_hint')}
              </p>
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full h-[52px] rounded-full on-brand font-heading font-bold text-sm tracking-tight flex items-center justify-center gap-2 active:scale-[0.98] transition-transform shadow-soft disabled:opacity-60 cursor-pointer mt-2"
              style={{ background: 'var(--gradient-brand)', color: 'var(--on-brand)' }}
            >
              {submitting && (
                <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
              )}
              <span>{submitting ? t('auth.creating_account') : t('auth.register_btn')}</span>
            </button>
          </form>

          {/* Unified Bottom Block */}
          <AuthSwitch mode="register" />

          <div className="text-center pt-1">
            <Link to="/driver/signup" className="text-xs font-bold text-muted hover:text-brand hover:underline">
              {t('auth.are_you_driver_signup', 'Are you a driver? Driver sign up')}
            </Link>
          </div>
        </div>
      </main>
    </div>
  )
}
