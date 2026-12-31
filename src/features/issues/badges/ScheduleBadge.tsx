/**
 * ScheduleBadge — due date and deferral of an issue (`bd update
 * --due` / `--defer`) as compact pills for list rows, board cards and
 * the detail header.
 *
 *   - overdue:  danger colour, "überfällig seit 2 T." style text
 *   - due soon: warning colour, the due date
 *   - later:    muted, the due date
 *   - deferred: muted, "zurückgestellt bis <date>"
 *
 * Returns `null` when the issue has neither date, so callers don't
 * have to gate.
 */
import type { CSSProperties } from 'react'
import { CalendarClock, Moon } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useMinuteClock } from '@/hooks/useClock'
import { useRules } from '@/services/preferences'
import { palette, space } from '@/lib/design-tokens'
import { pillBase } from './pill'
import {
  dueState,
  isDeferred,
  overdueText,
  type DueState,
  type Scheduled,
} from '@/lib/schedule'

export interface ScheduleBadgeProps {
  /** A list row or a detail: only the schedule fields are read. */
  issue: Scheduled
  /** Evaluation time; defaults to the shared minute clock. */
  now?: number
  variant?: 'row' | 'header'
}

const DAY_MS = 86_400_000

export function ScheduleBadge({
  issue,
  now: nowProp,
  variant = 'row',
}: ScheduleBadgeProps) {
  const { t, i18n } = useTranslation()
  const clock = useMinuteClock()
  const now = nowProp ?? clock
  const dueSoonHours = useRules()?.due_soon_hours
  const due = dueState(issue, now, dueSoonHours)
  const deferred = isDeferred(issue, now)
  if (due === null && !deferred) return null
  const iconSize = variant === 'header' ? 12 : 10
  const date = (value: string | null | undefined) =>
    value ? new Date(value).toLocaleDateString(i18n.language) : ''

  return (
    <span data-testid="schedule-badge" style={containerStyle}>
      {due !== null ? (
        <span
          data-testid="schedule-badge-due"
          data-due-state={due}
          title={t('beads.schedule.dueOn', { date: date(issue.due_at) })}
          style={{ ...pillBase, ...dueStyles[due] }}
        >
          <CalendarClock size={iconSize} aria-hidden="true" />
          <span>
            {due === 'overdue'
              ? overdueText(
                  t,
                  Math.floor((now - Date.parse(issue.due_at ?? '')) / DAY_MS)
                )
              : date(issue.due_at)}
          </span>
        </span>
      ) : null}
      {deferred ? (
        <span
          data-testid="schedule-badge-deferred"
          title={t('beads.schedule.deferredUntil', {
            date: date(issue.defer_until),
          })}
          style={{ ...pillBase, ...mutedStyle }}
        >
          <Moon size={iconSize} aria-hidden="true" />
          <span>{date(issue.defer_until)}</span>
        </span>
      ) : null}
    </span>
  )
}

const containerStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: space[1],
  flexShrink: 0,
}

const mutedStyle: CSSProperties = {
  color: palette.textMuted,
  backgroundColor: palette.chip,
  border: `1px solid ${palette.border}`,
}

const dueStyles: Record<DueState, CSSProperties> = {
  overdue: {
    color: palette.danger,
    backgroundColor: palette.chip,
    border: `1px solid ${palette.danger}`,
  },
  dueSoon: {
    color: palette.statusBlocked,
    backgroundColor: palette.warningMuted,
    border: `1px solid ${palette.warningBorder}`,
  },
  later: mutedStyle,
}
