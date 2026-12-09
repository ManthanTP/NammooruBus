import { useState, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { ShieldAlert, Lock, AlertCircle, KeyRound, Eye, EyeOff } from 'lucide-react'
import { useAuthStore } from '@/store/authStore'
import { useKeyLockout } from '@/lib/keyLockout'
import { classifyAuthError } from '@/lib/authErrors'
import LanguageToggle from '@/components/ui/LanguageToggle'
import Button from '@/components/ui/Button'
import RoadRibbon from '@/components/ui/RoadRibbon'
import KeyLockNotice from '@/components/ui/KeyLockNotice'

export default function AdminLoginPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { signIn, signOut, verifyAdminSecretKey } = useAuthStore()

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [secretKey, setSecretKey] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [showSecretKey, setShowSecretKey] = useState(false)
  const [errorMessage, setErrorMessage] = useState(null)
  const [errorField, setErrorField] = useState(null)
  const [loading, setLoading] = useState(false)

  const emailRef = useRef(null)
  const passwordRef = useRef(null)
  const secretKeyRef = useRef(null)

  const keyLock = useKeyLockout('admin', email)

  const focusField = (field) => {
    setTimeout(() => {
      if (field === 'email') emailRef.current?.focus()
      else if (field === 'secretKey') secretKeyRef.current?.focus()
      else passwordRef.current?.focus()
    }, 0)
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (keyLock.isLocked || loading) return

    setErrorMessage(null)
    setErrorField(null)

    const cleanEmail = email.trim()
    if (!cleanEmail) {
      setErrorField('email')
      setErrorMessage(t('auth.errors.email_required', 'Please enter your email address.'))
      focusField('email')
      return
    }

    if (!password) {
      setErrorField('password')
      setErrorMessage(t('auth.errors.password_required', 'Please enter your password.'))
      focusField('password')
      return
    }

    if (!secretKey.trim()) {
      setErrorField('secretKey')
      setErrorMessage(t('auth.errors.admin_secret_required', 'Please enter the admin security key.'))
      focusField('secretKey')
      return
    }

    setLoading(true)
    try {
      // 1. Server-side hash verification + 3-attempt progressive lockout (1m -> 5m -> 15m -> 1h -> 24h)
      const keyResult = await verifyAdminSecretKey({
        email: cleanEmail,
        secretKey: secretKey.trim(),
      })

      if (!keyResult?.ok) {
        if (keyResult?.code === 'not_configured') {
          setErrorField('secretKey')
          setErrorMessage(
            t('auth.errors.admin_key_not_configured', 'Admin security key is not configured on the server.')
          )
        } else if (keyResult?.code === 'error' && !keyResult?.locked && keyResult?.remaining_attempts === undefined) {
          setErrorField('form')
          setErrorMessage(t('auth.errors.network_error', 'Network error. Check your internet connection and try again.'))
        } else {
          keyLock.applyServerResult(keyResult)
          setSecretKey('')
          setErrorField('secretKey')
          setErrorMessage(null)
        }
        focusField('secretKey')
        return
      }

      keyLock.applyServerResult({ ok: true })

      // 2. Normal Supabase Auth credential verification + server role check
      const { profile, error } = await signIn(cleanEmail, password)

      if (error || !profile) {
        const mapped = classifyAuthError(error, 'signin')
        setPassword('')
        setErrorField(mapped.field === 'email' ? 'email' : 'password')
        setErrorMessage(t(mapped.messageKey, mapped.defaultMessage))
        focusField(mapped.field === 'email' ? 'email' : 'password')
        return
      }

      if (profile.role !== 'admin') {
        await signOut()
        setPassword('')
        setErrorField('email')
        setErrorMessage(
          t('auth.errors.admin_role_required', 'This account does not have administrator access.')
        )
        focusField('email')
        return
      }

      navigate('/12345678/admin/dashboard')
    } finally {
      setLoading(false)
    }
  }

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
              {t('auth.admin_sign_in_desc', 'Enter your administrative credentials and security key')}
            </p>
          </div>

          <KeyLockNotice
            isLocked={keyLock.isLocked}
            remainingSeconds={keyLock.remainingSeconds}
            wrongAttemptMessage={keyLock.wrongAttemptMessage}
            remainingAttempts={keyLock.remainingAttempts}
          />

          {errorMessage && !keyLock.isLocked && (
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
                disabled={keyLock.isLocked || loading}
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
                  disabled={keyLock.isLocked || loading}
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

            <div>
              <label htmlFor="admin-secret-key" className="block text-xs font-bold text-text mb-1 flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-muted" />
                <span>{t('auth.admin_secret_label')}</span>
              </label>
              <div className="relative">
                <input
                  ref={secretKeyRef}
                  id="admin-secret-key"
                  type={showSecretKey ? 'text' : 'password'}
                  value={secretKey}
                  onChange={(e) => {
                    setSecretKey(e.target.value)
                    if (errorMessage) setErrorMessage(null)
                    if (errorField === 'secretKey') setErrorField(null)
                  }}
                  placeholder={t('auth.admin_secret_placeholder')}
                  required
                  disabled={keyLock.isLocked || loading}
                  aria-invalid={errorField === 'secretKey' || keyLock.isLocked}
                  className={`w-full h-12 px-3.5 pr-11 bg-surface-2 border rounded-input text-sm text-text placeholder:text-muted focus:outline-none transition disabled:opacity-50 ${
                    errorField === 'secretKey' || keyLock.isLocked ? 'border-danger focus:border-danger' : 'border-line focus:border-brand'
                  }`}
                />
                <button
                  type="button"
                  onClick={() => setShowSecretKey(!showSecretKey)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted hover:text-text transition p-1"
                  aria-label={showSecretKey ? t('auth.hide_key', 'Hide key') : t('auth.show_key', 'Show key')}
                >
                  {showSecretKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <Button
              type="submit"
              variant="primary"
              size="lg"
              disabled={keyLock.isLocked || loading}
              className="w-full mt-2 flex items-center justify-center gap-2"
            >
              {loading && <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />}
              <span>
                {loading
                  ? t('auth.signing_in', 'Signing in...')
                  : keyLock.isLocked
                    ? t('auth.locked_countdown_btn', {
                        time: keyLock.formattedCountdown,
                        defaultValue: `Locked (${keyLock.formattedCountdown})`,
                      })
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
