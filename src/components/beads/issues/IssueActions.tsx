/**
 * IssueActions — close / reopen / delete for the issue detail drawer
 * (Collier-amv).
 *
 * - Close opens an inline form with an optional reason
 *   (`bd close <id> [--reason …]`).
 * - Reopen is a single click (`bd reopen <id>`), shown for closed issues.
 * - Delete opens an inline confirmation that only enables the delete
 *   button once the user has typed the issue id. `bd delete --force`
 *   cannot be undone, hence the typed gate.
 *
 * The forms are inline rather than nested modals: the drawer already
 * owns the focus trap, and inline controls stay reachable by Tab.
 *
 * State onion (per AGENTS.md): which form is open + drafts → `useState`;
 * the bd writes → TanStack Query `useMutation`. On success the list /
 * show caches are patched (close / reopen) or the issue is dropped
 * (delete), and every other `['beads', …]` view refetches.
 */
import { useState, type CSSProperties, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { commands } from '@/lib/tauri-bindings'
import type { Issue } from '@/lib/bindings'
import { palette, space, type } from '@/lib/design-tokens'
import {
  actionButtonStyle,
  buttonDisabledStyle,
  inputStyle,
} from '@/lib/form-styles'
import { formatError } from '@/lib/error-format'

export interface IssueActionsProps {
  /** Repository root, passed to every command. */
  cwd: string
  /** The issue shown in the drawer. */
  issue: Issue
  /** Fires after a successful delete; the drawer closes itself. */
  onDeleted: () => void
}

type OpenForm = 'none' | 'close' | 'delete'

export function IssueActions({ cwd, issue, onDeleted }: IssueActionsProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [openForm, setOpenForm] = useState<OpenForm>('none')
  const [reason, setReason] = useState('')
  const [confirmId, setConfirmId] = useState('')

  const isClosed = issue.status === 'closed'

  /** Patch the cached copies of this issue, then refetch the rest. */
  const applyUpdated = (updated: Issue) => {
    queryClient.setQueriesData<Issue[]>(
      { queryKey: ['beads', 'list', cwd] },
      prev => (prev ? prev.map(i => (i.id === updated.id ? updated : i)) : prev)
    )
    queryClient.setQueryData<Issue>(['beads', 'show', cwd, issue.id], prev =>
      // Keep the drawer's dependency arrays: close/reopen return the
      // bare issue without them.
      prev ? { ...prev, ...updated } : updated
    )
    void queryClient.invalidateQueries({ queryKey: ['beads'] })
  }

  const closeMutation = useMutation({
    mutationFn: async (closeReason: string) => {
      const trimmed = closeReason.trim()
      const result = await commands.bdClose(
        cwd,
        issue.id,
        trimmed.length > 0 ? trimmed : null
      )
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: updated => {
      applyUpdated(updated)
      setOpenForm('none')
      setReason('')
      toast.success(t('beads.issueActions.closed', { id: issue.id }))
    },
  })

  // «Übernehmen»: `bd update --claim` sets the assignee to the
  // current bd actor and the status to in_progress in one atomic
  // write (Collier-3rb).
  const claimMutation = useMutation({
    mutationFn: async () => {
      const result = await commands.bdUpdate(cwd, issue.id, { claim: true })
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: updated => {
      applyUpdated(updated)
      toast.success(t('beads.issueActions.claimed', { id: issue.id }))
    },
  })

  const reopenMutation = useMutation({
    mutationFn: async () => {
      const result = await commands.bdReopen(cwd, issue.id)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: updated => {
      applyUpdated(updated)
      toast.success(t('beads.issueActions.reopened', { id: issue.id }))
    },
  })

  const deleteMutation = useMutation({
    mutationFn: async () => {
      const result = await commands.bdDelete(cwd, issue.id)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: () => {
      queryClient.setQueriesData<Issue[]>(
        { queryKey: ['beads', 'list', cwd] },
        prev => (prev ? prev.filter(i => i.id !== issue.id) : prev)
      )
      queryClient.removeQueries({ queryKey: ['beads', 'show', cwd, issue.id] })
      void queryClient.invalidateQueries({ queryKey: ['beads'] })
      toast.success(t('beads.issueActions.deleted', { id: issue.id }))
      onDeleted()
    },
  })

  const pending =
    claimMutation.isPending ||
    closeMutation.isPending ||
    reopenMutation.isPending ||
    deleteMutation.isPending
  const error =
    claimMutation.error ??
    closeMutation.error ??
    reopenMutation.error ??
    deleteMutation.error

  const openOnly = (form: OpenForm) => {
    claimMutation.reset()
    closeMutation.reset()
    reopenMutation.reset()
    deleteMutation.reset()
    setReason('')
    setConfirmId('')
    setOpenForm(form)
  }

  const handleCloseSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (pending) return
    closeMutation.mutate(reason)
  }

  const deleteConfirmed = confirmId.trim() === issue.id
  const handleDeleteSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (pending || !deleteConfirmed) return
    deleteMutation.mutate()
  }

  return (
    <div data-testid="issue-actions" style={containerStyle}>
      <div style={rowStyle}>
        {!isClosed && issue.status !== 'in_progress' ? (
          <button
            type="button"
            data-testid="issue-action-claim"
            onClick={() => {
              openOnly('none')
              claimMutation.mutate()
            }}
            disabled={pending}
            style={pending ? buttonDisabledStyle : actionButtonStyle}
          >
            {claimMutation.isPending
              ? t('beads.issueActions.claiming')
              : t('beads.issueActions.claim')}
          </button>
        ) : null}
        {isClosed ? (
          <button
            type="button"
            data-testid="issue-action-reopen"
            onClick={() => {
              openOnly('none')
              reopenMutation.mutate()
            }}
            disabled={pending}
            style={pending ? buttonDisabledStyle : actionButtonStyle}
          >
            {reopenMutation.isPending
              ? t('beads.issueActions.reopening')
              : t('beads.issueActions.reopen')}
          </button>
        ) : (
          <button
            type="button"
            data-testid="issue-action-close"
            aria-expanded={openForm === 'close'}
            onClick={() => openOnly(openForm === 'close' ? 'none' : 'close')}
            disabled={pending}
            style={pending ? buttonDisabledStyle : actionButtonStyle}
          >
            {t('beads.issueActions.close')}
          </button>
        )}
        <button
          type="button"
          data-testid="issue-action-delete"
          aria-expanded={openForm === 'delete'}
          onClick={() => openOnly(openForm === 'delete' ? 'none' : 'delete')}
          disabled={pending}
          style={pending ? buttonDisabledStyle : destructiveButtonStyle}
        >
          {t('beads.issueActions.delete')}
        </button>
      </div>

      {openForm === 'close' && !isClosed ? (
        <form
          data-testid="issue-close-form"
          onSubmit={handleCloseSubmit}
          style={formStyle}
        >
          <label style={labelStyle}>
            {t('beads.issueActions.reason')}
            <input
              type="text"
              data-testid="issue-close-reason"
              value={reason}
              onChange={e => setReason(e.target.value)}
              placeholder={t('beads.issueActions.reasonPlaceholder')}
              disabled={pending}
              style={inputStyle}
              autoFocus
            />
          </label>
          <div style={rowStyle}>
            <button
              type="button"
              data-testid="issue-close-cancel"
              onClick={() => openOnly('none')}
              disabled={pending}
              style={actionButtonStyle}
            >
              {t('beads.common.cancel')}
            </button>
            <button
              type="submit"
              data-testid="issue-close-confirm"
              disabled={pending}
              style={pending ? buttonDisabledStyle : actionButtonStyle}
            >
              {closeMutation.isPending
                ? t('beads.issueActions.closing')
                : t('beads.issueActions.confirmClose')}
            </button>
          </div>
        </form>
      ) : null}

      {openForm === 'delete' ? (
        <form
          data-testid="issue-delete-form"
          onSubmit={handleDeleteSubmit}
          style={formStyle}
        >
          <p style={warningStyle}>{t('beads.issueActions.deleteWarning')}</p>
          <label style={labelStyle}>
            {t('beads.issueActions.deleteConfirmLabel', { id: issue.id })}
            <input
              type="text"
              data-testid="issue-delete-confirm-input"
              value={confirmId}
              onChange={e => setConfirmId(e.target.value)}
              placeholder={issue.id}
              disabled={pending}
              style={inputStyle}
              autoComplete="off"
              spellCheck={false}
              autoFocus
            />
          </label>
          <div style={rowStyle}>
            <button
              type="button"
              data-testid="issue-delete-cancel"
              onClick={() => openOnly('none')}
              disabled={pending}
              style={actionButtonStyle}
            >
              {t('beads.common.cancel')}
            </button>
            <button
              type="submit"
              data-testid="issue-delete-confirm"
              disabled={pending || !deleteConfirmed}
              style={
                pending || !deleteConfirmed
                  ? buttonDisabledStyle
                  : destructiveButtonStyle
              }
            >
              {deleteMutation.isPending
                ? t('beads.issueActions.deleting')
                : t('beads.issueActions.confirmDelete')}
            </button>
          </div>
        </form>
      ) : null}

      {error ? (
        <div data-testid="issue-action-error" role="alert" style={errorStyle}>
          {formatError(error, t('beads.issueActions.failed'))}
        </div>
      ) : null}
    </div>
  )
}

const containerStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[2],
}

const rowStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: space[2],
}

// The brand colour is reserved for destructive actions (AC-14).
const destructiveButtonStyle: CSSProperties = {
  ...actionButtonStyle,
  color: palette.danger,
  borderColor: palette.danger,
}

const formStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[2],
  backgroundColor: palette.surface,
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: palette.borderStrong,
  padding: space[3],
}

const labelStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[1],
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  fontWeight: type.fontWeight.medium,
  color: palette.textMuted,
}

const warningStyle: CSSProperties = {
  margin: 0,
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  color: palette.textPrimary,
}

const errorStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  color: palette.textPrimary,
  backgroundColor: palette.surface,
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: palette.borderStrong,
  paddingInline: space[3],
  paddingBlock: space[2],
}
