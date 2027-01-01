import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, RotateCw } from 'lucide-react'
import { Button } from '@/components/ui/button'

export interface ErrorNoticeProps {
  /** The explained error, already passed through formatBdError. */
  children: ReactNode
  /** Shows «Try again» when given, usually a query's refetch. */
  onRetry?: () => void
  /** Disables the retry button while a refetch runs. */
  retrying?: boolean
  className?: string
  'data-testid'?: string
}

/**
 * The one error state for a view or panel that could not load: a red
 * outlined box with an icon, the explained message and, when the read
 * can be repeated, a «Try again» button. Announced as an alert.
 */
export function ErrorNotice({
  children,
  onRetry,
  retrying = false,
  className,
  'data-testid': testId,
}: ErrorNoticeProps) {
  const { t } = useTranslation()
  return (
    <div
      role="alert"
      data-testid={testId}
      className={`flex items-start gap-2 rounded-md border border-[color:var(--danger-border)] bg-[color:var(--danger-muted)] px-3 py-2 text-xs text-[color:var(--danger)] ${className ?? ''}`}
    >
      <AlertTriangle
        aria-hidden="true"
        className="mt-px size-3.5 shrink-0"
        strokeWidth={2}
      />
      <div className="min-w-0 flex-1 break-words">{children}</div>
      {onRetry ? (
        <Button
          size="sm"
          variant="outline"
          className="-my-1 shrink-0 text-[color:var(--foreground)]"
          data-testid={testId ? `${testId}-retry` : undefined}
          disabled={retrying}
          onClick={onRetry}
        >
          <RotateCw aria-hidden="true" />
          {t('common.tryAgain')}
        </Button>
      ) : null}
    </div>
  )
}
