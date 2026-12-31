/**
 * History tab of the issue detail (wave «Collier verbindet»,
 * package 3): what changed at each commit, newest first
 * (`bd_history_steps`, from `bd history`), with «Restore» for an old
 * value. Restoring is an ordinary `bd update`, so it shows up as a new
 * step itself and can be undone the same way.
 *
 * The query key stays `['beads', 'history', cwd, id]`: the watcher
 * refetches it when the issue changes outside the app.
 */
import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { commands } from '@/lib/tauri-bindings'
import type { HistoryField, UpdateInput } from '@/lib/bindings'
import { restoreInput } from '@/lib/history-restore'
import { palette, space, type } from '@/lib/design-tokens'
import { formatBdError } from '@/lib/error-format'
import { statusLabel, typeLabel } from '@/lib/issue-labels'

function formatDate(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString()
}

/** A value as the detail shows it (P2, «In Progress», …). */
function display(
  t: TFunction,
  field: HistoryField,
  value: string | null | undefined
) {
  if (value === null || value === undefined) return t('beads.history.unset')
  switch (field) {
    case 'priority':
      return `P${value}`
    case 'status':
      return statusLabel(t, value)
    case 'issue_type':
      return typeLabel(t, value)
    default:
      return value
  }
}

export function HistoryTab({ cwd, issueId }: { cwd: string; issueId: string }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: ['beads', 'history', cwd, issueId],
    queryFn: async () => {
      const result = await commands.bdHistorySteps(cwd, issueId)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
  const restore = useMutation({
    mutationFn: async (input: UpdateInput) => {
      const result = await commands.bdUpdate(cwd, issueId, input, null)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: () => {
      toast.success(t('beads.history.restored'))
      void queryClient.invalidateQueries({ queryKey: ['beads'] })
    },
    onError: error => toast.error(formatBdError(error)),
  })

  if (query.isLoading) {
    return (
      <div data-testid="history-loading" style={messageStyle}>
        {t('beads.issueDetail.loading')}
      </div>
    )
  }
  if (query.isError) {
    return (
      <div data-testid="history-error" style={messageStyle} role="alert">
        {formatBdError(query.error)}
      </div>
    )
  }
  const steps = query.data ?? []
  if (steps.length === 0) {
    return (
      <div data-testid="history-empty" style={messageStyle}>
        {t('beads.issueDetail.history.empty')}
      </div>
    )
  }
  return (
    <ul data-testid="history-list" style={listStyle}>
      {steps.map(step => (
        <li
          key={step.commit}
          data-testid="history-row"
          data-history-id={step.commit}
          style={rowStyle}
        >
          <div style={headerStyle}>
            <span style={monoStyle}>{formatDate(step.at)}</span>
            {step.created ? (
              <span style={actionStyle}>{t('beads.history.created')}</span>
            ) : null}
            {step.committer ? (
              <span style={monoStyle}>{step.committer}</span>
            ) : null}
          </div>
          {step.changes.length > 0 ? (
            <ul style={changesStyle}>
              {step.changes.map(change => {
                const input = restoreInput(change)
                return (
                  <li
                    key={change.field}
                    data-testid="history-change"
                    data-field={change.field}
                    style={changeStyle}
                  >
                    <span style={actionStyle}>
                      {t(`beads.history.field.${change.field}`)}
                    </span>{' '}
                    {change.field === 'description' ? (
                      t('beads.history.descriptionChanged')
                    ) : (
                      <>
                        {display(t, change.field, change.old)} →{' '}
                        {display(t, change.field, change.new)}
                      </>
                    )}
                    {input ? (
                      <button
                        type="button"
                        data-testid="history-restore"
                        style={restoreStyle}
                        disabled={restore.isPending}
                        title={t('beads.history.restoreHint')}
                        onClick={() => restore.mutate(input)}
                      >
                        {t('beads.history.restore')}
                      </button>
                    ) : null}
                  </li>
                )
              })}
            </ul>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

const messageStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.sm,
  color: palette.textMuted,
  padding: space[2],
}
const listStyle: CSSProperties = {
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: space[2],
}
const rowStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[1],
  borderLeft: `2px solid ${palette.borderStrong}`,
  paddingInline: space[3],
  paddingBlock: space[2],
}
const headerStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  gap: space[2],
  flexWrap: 'wrap',
}
const monoStyle: CSSProperties = {
  fontFamily: 'ui-monospace, SFMono-Regular, monospace',
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
}
const actionStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.sm,
  fontWeight: type.fontWeight.medium,
  color: palette.textPrimary,
}
const changesStyle: CSSProperties = {
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: space[1],
}
const changeStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.sm,
  color: palette.textPrimary,
}
const restoreStyle: CSSProperties = {
  marginInlineStart: space[2],
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
  textDecoration: 'underline',
  background: 'none',
  border: 'none',
  cursor: 'pointer',
  padding: 0,
}
