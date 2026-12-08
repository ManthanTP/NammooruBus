import { Users } from 'lucide-react'
import { useTranslation } from 'react-i18next'

/**
 * CrowdMeter — crowd pill (Empty / Moderate / Full / Unknown with 3-bar icon).
 */
export default function CrowdMeter({ level = 'unknown', className = '' }) {
  const { t } = useTranslation()

  const normLevel =
    level === 'full' || level === 3 || level === '3'
      ? 'full'
      : level === 'moderate' || level === 2 || level === '2'
        ? 'moderate'
        : level === 'empty' || level === 1 || level === '1'
          ? 'empty'
          : 'unknown'

  const config = {
    empty: {
      bars: 1,
      label: t('crowd.empty', 'Seats free'),
      color: 'bg-cobalt-500',
      textClass: 'text-cobalt-500',
    },
    moderate: {
      bars: 2,
      label: t('crowd.moderate', 'Filling up'),
      color: 'bg-amber-500',
      textClass: 'text-[#7A4D00] dark:text-amber-400',
    },
    full: {
      bars: 3,
      label: t('crowd.full', 'Packed'),
      color: 'bg-danger',
      textClass: 'text-danger',
    },
    unknown: {
      bars: 0,
      label: t('crowd.unknown', 'Unknown'),
      color: 'bg-line',
      textClass: 'text-muted',
    },
  }[normLevel]

  return (
    <div className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-pill bg-sky-50 dark:bg-surface-2 border border-line ${className}`}>
      <Users className="w-3.5 h-3.5 text-muted" />
      <div className="flex items-center gap-0.5" aria-hidden="true">
        {[1, 2, 3].map((barIndex) => (
          <span
            key={barIndex}
            className={`w-1.5 h-2.5 rounded-full ${barIndex <= config.bars ? config.color : 'bg-line'}`}
          />
        ))}
      </div>
      <span className={`text-[10.5px] font-bold ${config.textClass}`}>
        {config.label}
      </span>
    </div>
  )
}
