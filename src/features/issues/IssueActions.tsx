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
 * Claim and close (or reopen) are buttons; the rarer actions sit in a
 * «More» menu: close as duplicate / replaced (handled by
 * IssueReplaceForm through a `replace` request) and, set apart below a
 * separator in the danger colour, delete.
 *
 * Every button runs a command from `issue-commands` (the same ones the
 * command palette offers); the commands hand the request back here
 * through `useUIStore.requestIssueAction`, so both paths share the
 * forms and the pending/error state (Collier-0c0).
 *
 * State onion (per AGENTS.md): which form is open + drafts → `useState`;
 * the bd writes → TanStack Query `useMutation`. On success the cached
 * detail is patched (close / reopen / claim) or removed (delete), and
 * every `['beads', …]` view refetches. The list rows come from the
 * watcher: Rust sends the answered row as a batch right away, and a
 * deleted issue leaves the list with the watcher's next read.
 */
import {
  useEffect,
  useEffectEvent,
  useState,
  type CSSProperties,
  type FormEvent,
} from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { commands } from '@/lib/tauri-bindings'
import type { Issue } from '@/lib/bindings'
import { palette, space, type } from '@/lib/design-tokens'
import {
  errorBoxStyle,
  actionButtonStyle,
  buttonDisabledStyle,
  inputStyle,
} from '@/lib/form-styles'
import { formatError } from '@/lib/error-format'
import { executeCommand, useCommandContext } from '@/lib/commands'
import { useUIStore, type IssueActionRequest } from '@/store/ui-store'
import { MoreHorizontal } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useWorkspaceStore } from '@/store/workspace-store'

export interface IssueActionsProps {
  /** Repository root, passed to every command. */
  cwd: string
  /** The issue shown in the drawer. */
  issue: Issue
  /** Fires after a successful delete; the drawer closes itself. */
  onDeleted: () => void
}

type OpenForm = 'none' | 'close' | 'delete'

/** Target of a drawer write, fixed when the write starts (Collier-wrb). */
interface ActionTarget {
  cwd: string
  id: string
}

export function IssueActions({ cwd, issue, onDeleted }: IssueActionsProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const commandContext = useCommandContext()
  const [openForm, setOpenForm] = useState<OpenForm>('none')
  const [reason, setReason] = useState('')
  const [confirmId, setConfirmId] = useState('')

  const isClosed = issue.status === 'closed'
  const target: ActionTarget = { cwd, id: issue.id }

  /**
   * Patch the cached detail of the issue the write was started for,
   * then refetch the rest. The target comes from the mutation
   * variables, not the props: the user may have followed a dependency
   * link while the write ran, and the drawer now shows another issue.
   */
  const applyUpdated = (at: ActionTarget, updated: Issue) => {
    queryClient.setQueryData<Issue>(['beads', 'show', at.cwd, at.id], prev =>
      // Keep the drawer's dependency arrays: close/reopen return the
      // bare issue without them.
      prev ? { ...prev, ...updated } : updated
    )
    void queryClient.invalidateQueries({ queryKey: ['beads'] })
  }

  const closeMutation = useMutation({
    mutationFn: async (input: ActionTarget & { reason: string }) => {
      const trimmed = input.reason.trim()
      const result = await commands.bdClose(
        input.cwd,
        input.id,
        trimmed.length > 0 ? trimmed : null
      )
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: (updated, input) => {
      applyUpdated(input, updated)
      setOpenForm('none')
      setReason('')
      toast.success(t('beads.issueActions.closed', { id: input.id }))
    },
  })

  // «Übernehmen»: `bd update --claim` sets the assignee to the
  // current bd actor and the status to in_progress in one atomic
  // write (Collier-3rb).
  const claimMutation = useMutation({
    mutationFn: async (input: ActionTarget) => {
      // No optimistic row: who the claim assigns is bd's to say.
      const result = await commands.bdUpdate(
        input.cwd,
        input.id,
        { claim: true },
        null
      )
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: (updated, input) => {
      applyUpdated(input, updated)
      toast.success(t('beads.issueActions.claimed', { id: input.id }))
    },
  })

  const reopenMutation = useMutation({
    mutationFn: async (input: ActionTarget) => {
      const result = await commands.bdReopen(input.cwd, input.id)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: (updated, input) => {
      applyUpdated(input, updated)
      toast.success(t('beads.issueActions.reopened', { id: input.id }))
    },
  })

  const deleteMutation = useMutation({
    mutationFn: async (input: ActionTarget) => {
      const result = await commands.bdDelete(input.cwd, input.id)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: (_data, input) => {
      queryClient.removeQueries({
        queryKey: ['beads', 'show', input.cwd, input.id],
      })
      void queryClient.invalidateQueries({ queryKey: ['beads'] })
      toast.success(t('beads.issueActions.deleted', { id: input.id }))
      // Only close the drawer if it still shows the deleted issue.
      if (useWorkspaceStore.getState().selectedIssueId === input.id) {
        onDeleted()
      }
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

  /**
   * Carry out a request from the command system (palette or the
   * buttons below, which run the same commands). Claim and reopen
   * write at once; close and delete open their confirmation form.
   */
  const handleRequest = useEffectEvent((request: IssueActionRequest) => {
    if (request.issueId !== issue.id) return
    useUIStore.getState().clearIssueActionRequest()
    if (pending) return
    switch (request.kind) {
      case 'claim':
        if (isClosed || issue.status === 'in_progress') return
        openOnly('none')
        claimMutation.mutate(target)
        return
      case 'reopen':
        if (!isClosed) return
        openOnly('none')
        reopenMutation.mutate(target)
        return
      case 'close':
        if (!isClosed) openOnly('close')
        return
      case 'delete':
        openOnly('delete')
        return
      default:
        return
    }
  })

  useEffect(
    () =>
      useUIStore.subscribe(state => {
        const request = state.issueActionRequest
        if (
          request !== null &&
          request.kind !== 'labels' &&
          request.kind !== 'replace'
        ) {
          handleRequest(request)
        }
      }),
    []
  )

  const runCommand = (id: string) => {
    void executeCommand(id, commandContext, { issueId: issue.id })
  }

  const toggleForm = (form: 'close' | 'delete') => {
    if (openForm === form) {
      openOnly('none')
    } else {
      runCommand(form === 'close' ? 'close-issue' : 'delete-issue')
    }
  }

  const handleCloseSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (pending) return
    closeMutation.mutate({ ...target, reason })
  }

  const deleteConfirmed = confirmId.trim() === issue.id
  const handleDeleteSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (pending || !deleteConfirmed) return
    deleteMutation.mutate(target)
  }

  return (
    <div data-testid="issue-actions" style={containerStyle}>
      <div style={rowStyle}>
        {!isClosed && issue.status !== 'in_progress' ? (
          <button
            type="button"
            data-testid="issue-action-claim"
            onClick={() => runCommand('claim-issue')}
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
            onClick={() => runCommand('reopen-issue')}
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
            onClick={() => toggleForm('close')}
            disabled={pending}
            style={pending ? buttonDisabledStyle : actionButtonStyle}
          >
            {t('beads.issueActions.close')}
          </button>
        )}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger
            data-testid="issue-action-more"
            aria-label={t('beads.issueActions.more')}
            title={t('beads.issueActions.more')}
            disabled={pending}
            style={pending ? buttonDisabledStyle : moreButtonStyle}
          >
            <MoreHorizontal size={14} aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {!isClosed ? (
              <DropdownMenuItem
                data-testid="issue-action-replace"
                onSelect={() =>
                  useUIStore.getState().requestIssueAction('replace', issue.id)
                }
              >
                {t('beads.replace.open')}
              </DropdownMenuItem>
            ) : null}
            {!isClosed ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem
              data-testid="issue-action-delete"
              variant="destructive"
              onSelect={() => toggleForm('delete')}
            >
              {t('beads.issueActions.delete')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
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
        <div
          data-testid="issue-action-error"
          role="alert"
          style={errorBoxStyle}
        >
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

const moreButtonStyle: CSSProperties = {
  ...actionButtonStyle,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  paddingInline: space[2],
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
