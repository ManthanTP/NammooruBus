import { useTranslation } from 'react-i18next'
import { AlertCircle, Clock } from 'lucide-react'
import { formatLockCountdown } from '@/lib/keyLockout'

/**
 * Shared accessible alert component for Admin and Driver key lockouts & attempt feedback.
 */
export default function KeyLockNotice({
  isLocked,
  remainingSeconds,
  wrongAttemptMessage,
  remainingAttempts,
}) {
  const { t } = useTranslation()

  if (isLocked && remainingSeconds > 0) {
    const time = formatLockCountdown(remainingSeconds)
    return (
      <div
        role="alert"
        className="p-3 bg-danger/10 border border-danger/30 rounded-input text-xs text-danger font-semibold flex items-center gap-2"
      >
        <Clock className="w-4 h-4 shrink-0" />
        <span>
          {t('auth.lockout_countdown', {
            time,
            defaultValue: `Too many attempts. Try again in ${time}`,
          })}
        </span>
      </div>
    )
  }

  if (wrongAttemptMessage && remainingAttempts > 0 && remainingAttempts < 3) {
    const message =
      remainingAttempts === 1
        ? t('auth.lockout_wrong_attempts_one', {
            defaultValue: 'Wrong key. 1 attempt left',
          })
        : t('auth.lockout_wrong_attempts_other', {
            count: remainingAttempts,
            defaultValue: `Wrong key. ${remainingAttempts} attempts left`,
          })

    return (
      <div
        role="alert"
        className="p-3 bg-danger/10 border border-danger/30 rounded-input text-xs text-danger font-semibold flex items-center gap-2"
      >
        <AlertCircle className="w-4 h-4 shrink-0" />
        <span>{message}</span>
      </div>
    )
  }

  return null
}
