import { useTranslation } from 'react-i18next'

export interface LoadingRowsProps {
  /** Number of placeholder rows (default 3). */
  rows?: number
  /** Accessible name; defaults to «Loading…». */
  label?: string
  'data-testid'?: string
}

/**
 * The one loading state for lists and panels: a few quiet placeholder
 * bars with an accessible «Loading…» status. Pulses only when the user
 * has not asked for reduced motion.
 */
export function LoadingRows({
  rows = 3,
  label,
  'data-testid': testId,
}: LoadingRowsProps) {
  const { t } = useTranslation()
  return (
    <div
      role="status"
      aria-label={label ?? t('common.loading')}
      data-testid={testId}
      className="flex flex-col gap-2 py-1"
    >
      {Array.from({ length: rows }, (_, i) => (
        <div
          key={i}
          aria-hidden="true"
          data-testid="loading-row"
          className="h-8 rounded-md bg-[color:var(--surface-high)] motion-safe:animate-pulse"
          style={{ opacity: 1 - i * 0.2 }}
        />
      ))}
    </div>
  )
}
