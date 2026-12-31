/**
 * Due date and deferral of one issue in the detail view
 * (`bd update --due` / `--defer`).
 *
 * Two date inputs in the local time zone. A picked date is sent as
 * an RFC 3339 time (`fromDateInput`): the last second of the day for
 * a due date, midnight for a deferral. The clear button sends '',
 * which clears the field (bd reopens a deferred issue then).
 */
import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { X } from 'lucide-react'
import type { Issue } from '@/lib/bindings'
import { useIssueFieldUpdate } from '@/hooks/useIssueFieldUpdate'
import { palette, space, type } from '@/lib/design-tokens'
import { selectStyle } from '@/lib/form-styles'
import { fromDateInput, toDateInput } from '@/lib/schedule'

type Field = 'due' | 'defer'

const FIELDS: Record<
  Field,
  { issueKey: 'due_at' | 'defer_until'; endOfDay: boolean }
> = {
  due: { issueKey: 'due_at', endOfDay: true },
  defer: { issueKey: 'defer_until', endOfDay: false },
}

export function ScheduleFields({ cwd, issue }: { cwd: string; issue: Issue }) {
  const { t } = useTranslation()
  return (
    <div data-testid="schedule-fields" style={rowStyle}>
      <ScheduleField cwd={cwd} issue={issue} field="due" />
      <ScheduleField cwd={cwd} issue={issue} field="defer" />
      <span style={hintStyle}>{t('beads.schedule.deferHint')}</span>
    </div>
  )
}

function ScheduleField({
  cwd,
  issue,
  field,
}: {
  cwd: string
  issue: Issue
  field: Field
}) {
  const { t } = useTranslation()
  const cfg = FIELDS[field]
  const mutation = useIssueFieldUpdate<string>({
    cwd,
    issueId: issue.id,
    buildInput: value => ({ [field]: value }),
    applyToRow: (row, value) => ({
      ...row,
      [cfg.issueKey]: value === '' ? null : value,
    }),
    applyToIssue: (cached, value) => ({
      ...cached,
      [cfg.issueKey]: value === '' ? null : value,
    }),
    errorLogMessage: `${field} update failed`,
    errorFallback: t('beads.schedule.saveFailed'),
  })
  const current = toDateInput(issue[cfg.issueKey])
  const save = (date: string) => {
    const next = date === '' ? '' : fromDateInput(date, cfg.endOfDay)
    if (date === current) return
    mutation.mutate(next, {
      onSuccess: () => toast.success(t('beads.schedule.saved')),
    })
  }
  const label = t(`beads.schedule.field.${field}`)
  return (
    <label style={fieldStyle}>
      <span style={labelStyle}>{label}</span>
      <input
        type="date"
        data-testid={`schedule-${field}-input`}
        value={current}
        disabled={mutation.isPending}
        onChange={e => save(e.target.value)}
        style={dateStyle}
      />
      {current !== '' ? (
        <button
          type="button"
          data-testid={`schedule-${field}-clear`}
          aria-label={t('beads.schedule.clear', { field: label })}
          disabled={mutation.isPending}
          onClick={() => save('')}
          style={clearStyle}
        >
          <X size={12} aria-hidden="true" />
        </button>
      ) : null}
    </label>
  )
}

const rowStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: space[3],
}

const fieldStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: space[1],
}

const labelStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
}

const dateStyle: CSSProperties = { ...selectStyle, width: 'auto' }

const clearStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  padding: 2,
  border: 'none',
  background: 'transparent',
  color: palette.textMuted,
  cursor: 'pointer',
}

const hintStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
}
