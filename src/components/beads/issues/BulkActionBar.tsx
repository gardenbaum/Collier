/**
 * BulkActionBar — acts on every issue ticked in the issue list
 * (Collier-qht): close, add a label, set the priority, assign.
 *
 * Each action is one `bd` process (`bd close a b c`, `bd update a b c
 * --priority 1`, `bd label add a b c urgent`). The output is not
 * decoded; on settle every `['beads', …]` query is invalidated so the
 * list, sidebar facets and an open drawer refetch. A partial failure
 * (bd refusing one of the ids) still refetches, so the issues that did
 * change show up, and bd's message is shown inline.
 *
 * State onion: the selection lives in IssueListView (`useState`); this
 * bar owns only its inputs and the mutation.
 */
import { useState, type CSSProperties, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { commands } from '@/lib/tauri-bindings'
import { useAssigneeFacets } from '@/hooks/useIssueFacets'
import type { IssuePriority } from '@/lib/bindings'
import { palette, space, type } from '@/lib/design-tokens'
import {
  actionButtonStyle,
  buttonDisabledStyle,
  inputStyle,
  selectStyle,
} from '@/lib/form-styles'
import { formatError } from '@/lib/error-format'

export interface BulkActionBarProps {
  cwd: string
  /** Ids of the ticked issues that are currently in the list. */
  selectedIds: string[]
  /** Number of issues in the (filtered) list, for "Select all". */
  visibleCount: number
  onSelectAll: () => void
  onClear: () => void
}

type BulkAction =
  | { kind: 'close' }
  | { kind: 'priority'; value: number }
  | { kind: 'assignee'; value: string }
  | { kind: 'label'; value: string }

const PRIORITIES = [0, 1, 2, 3, 4] as const
const UNASSIGNED = '__unassigned__'
const PLACEHOLDER = ''

export function BulkActionBar({
  cwd,
  selectedIds,
  visibleCount,
  onSelectAll,
  onClear,
}: BulkActionBarProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [label, setLabel] = useState('')

  const assigneesQuery = useAssigneeFacets(cwd)

  const mutation = useMutation({
    mutationFn: async (action: BulkAction) => {
      const ids = selectedIds
      const result =
        action.kind === 'close'
          ? await commands.bdBulkClose(cwd, ids, null)
          : action.kind === 'label'
            ? await commands.bdBulkLabelAdd(cwd, ids, action.value)
            : await commands.bdBulkUpdate(
                cwd,
                ids,
                action.kind === 'priority'
                  ? // The Rust side reads IssuePriority as a bare u8
                    // (see InlinePriorityEdit for the same cast).
                    { priority: action.value as unknown as IssuePriority }
                  : { assignee: action.value }
              )
      if (result.status === 'ok') return { action, count: ids.length }
      throw result.error
    },
    onSuccess: ({ action, count }) => {
      if (action.kind === 'close') onClear()
      if (action.kind === 'label') setLabel('')
      toast.success(t('beads.bulk.done', { count }))
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['beads'] })
    },
  })

  const count = selectedIds.length
  const pending = mutation.isPending
  const buttonStyle = pending ? buttonDisabledStyle : actionButtonStyle

  const handleLabelSubmit = (e: FormEvent) => {
    e.preventDefault()
    const trimmed = label.trim()
    if (pending || trimmed.length === 0) return
    mutation.mutate({ kind: 'label', value: trimmed })
  }

  return (
    <div
      data-testid="bulk-action-bar"
      role="toolbar"
      aria-label={t('beads.bulk.toolbar')}
      style={barStyle}
    >
      <span data-testid="bulk-count" style={countStyle}>
        {t('beads.bulk.selected', { count })}
      </span>
      {count < visibleCount ? (
        <button
          type="button"
          data-testid="bulk-select-all"
          onClick={onSelectAll}
          disabled={pending}
          style={buttonStyle}
        >
          {t('beads.bulk.selectAll', { count: visibleCount })}
        </button>
      ) : null}
      <button
        type="button"
        data-testid="bulk-clear"
        onClick={() => {
          mutation.reset()
          onClear()
        }}
        disabled={pending}
        style={buttonStyle}
      >
        {t('beads.bulk.clear')}
      </button>

      <span style={dividerStyle} aria-hidden="true" />

      <button
        type="button"
        data-testid="bulk-close"
        onClick={() => mutation.mutate({ kind: 'close' })}
        disabled={pending}
        style={buttonStyle}
      >
        {t('beads.bulk.close')}
      </button>

      <select
        data-testid="bulk-priority"
        aria-label={t('beads.bulk.setPriority')}
        value={PLACEHOLDER}
        onChange={e => {
          if (e.target.value === PLACEHOLDER) return
          mutation.mutate({ kind: 'priority', value: Number(e.target.value) })
        }}
        disabled={pending}
        style={selectStyle}
      >
        <option value={PLACEHOLDER}>{t('beads.bulk.setPriority')}</option>
        {PRIORITIES.map(p => (
          <option key={p} value={String(p)}>
            {`P${p}`}
          </option>
        ))}
      </select>

      <select
        data-testid="bulk-assignee"
        aria-label={t('beads.bulk.assign')}
        value={PLACEHOLDER}
        onChange={e => {
          const raw = e.target.value
          if (raw === PLACEHOLDER) return
          mutation.mutate({
            kind: 'assignee',
            value: raw === UNASSIGNED ? '' : raw,
          })
        }}
        disabled={pending}
        style={selectStyle}
      >
        <option value={PLACEHOLDER}>{t('beads.bulk.assign')}</option>
        <option value={UNASSIGNED}>{t('beads.inlineEdit.unassigned')}</option>
        {(assigneesQuery.data ?? []).map(a => (
          <option key={a.assignee} value={a.assignee}>
            {a.assignee}
          </option>
        ))}
      </select>

      <form
        data-testid="bulk-label-form"
        onSubmit={handleLabelSubmit}
        style={labelFormStyle}
      >
        <input
          type="text"
          data-testid="bulk-label-input"
          value={label}
          onChange={e => setLabel(e.target.value)}
          placeholder={t('beads.bulk.labelPlaceholder')}
          aria-label={t('beads.bulk.labelPlaceholder')}
          disabled={pending}
          style={labelInputStyle}
        />
        <button
          type="submit"
          data-testid="bulk-label-add"
          disabled={pending || label.trim().length === 0}
          style={
            pending || label.trim().length === 0
              ? buttonDisabledStyle
              : actionButtonStyle
          }
        >
          {t('beads.bulk.addLabel')}
        </button>
      </form>

      {mutation.isError ? (
        <div data-testid="bulk-error" role="alert" style={errorStyle}>
          {formatError(mutation.error, t('beads.bulk.failed'))}
          {isPartialFailure(mutation.error, count) ? (
            <div data-testid="bulk-partial">{t('beads.bulk.partial')}</div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * bd applies a bulk command issue by issue, so a non-zero exit after
 * several ids may have changed some of them (C06). The lists refetch
 * on settle; the hint says why some rows already changed.
 */
function isPartialFailure(err: unknown, count: number): boolean {
  return (
    count > 1 &&
    typeof err === 'object' &&
    err !== null &&
    (err as { type?: unknown }).type === 'NonZeroExit'
  )
}

const barStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: space[2],
  padding: `${space[2]}px ${space[3]}px`,
  borderBottom: `1px solid ${palette.borderStrong}`,
  backgroundColor: palette.surface,
}

const countStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  fontWeight: type.fontWeight.medium,
  color: palette.textPrimary,
}

const dividerStyle: CSSProperties = {
  width: 1,
  alignSelf: 'stretch',
  backgroundColor: palette.border,
}

const labelFormStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: space[1],
}

const labelInputStyle: CSSProperties = {
  ...inputStyle,
  width: 140,
}

const errorStyle: CSSProperties = {
  flexBasis: '100%',
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  color: palette.textPrimary,
  border: `1px solid ${palette.borderStrong}`,
  padding: space[2],
}
