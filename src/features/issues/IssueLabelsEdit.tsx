/**
 * IssueLabelsEdit — add and remove labels on an existing issue
 * (Collier-amv).
 *
 * Shows the issue's labels as removable chips and a small «+ Label»
 * button after them; the button opens an input with suggestions from every label in the workspace (`bd label list-all`,
 * the same query the sidebar uses). Enter or the Add button runs
 * `bd label add`; a chip's × runs `bd label remove`. On an epic a
 * checkbox also passes a newly added label to the child issues
 * (`bd label propagate`).
 *
 * State onion (per AGENTS.md): the draft + the epic checkbox →
 * `useState`; the label list and the writes → TanStack Query. After a
 * write the show/list/labels caches refetch, so the chips, the
 * sidebar facet and the list rows all pick up the change.
 */
import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useLabelFacets } from '@/hooks/useIssueFacets'
import { useTranslation } from 'react-i18next'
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
import { useUIStore } from '@/store/ui-store'
import { Plus } from 'lucide-react'
import { LabelChip } from './badges/LabelChip'

export interface IssueLabelsEditProps {
  /** Repository root, passed to every command. */
  cwd: string
  /** The issue whose labels are edited. */
  issue: Issue
}

export function IssueLabelsEdit({ cwd, issue }: IssueLabelsEditProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const suggestionsId = useId()
  const [draft, setDraft] = useState('')
  const [propagate, setPropagate] = useState(false)
  // The input stays folded behind «+ Label» until it is wanted: an
  // empty input field in every issue header costs a row of height.
  const [adding, setAdding] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const current = (issue.labels ?? []).map(l => l.name)
  const isEpic = issue.issue_type === 'epic'

  const allLabelsQuery = useLabelFacets(cwd)
  const suggestions = (allLabelsQuery.data ?? [])
    .map(l => l.label)
    .filter(l => !current.includes(l))

  const refetch = () => {
    // Show + every list variant + the label facet. The broad prefix
    // also catches epics/status views that read the list cache.
    void queryClient.invalidateQueries({ queryKey: ['beads'] })
  }

  const addMutation = useMutation({
    mutationFn: async (input: {
      label: string
      toChildren: boolean
      alreadyOnIssue: boolean
    }) => {
      // The label may already sit on the epic: then only pass it on
      // (retry after a failed propagate, or new children; Collier-y84).
      if (!input.alreadyOnIssue) {
        const added = await commands.bdLabelAdd(cwd, issue.id, input.label)
        if (added.status !== 'ok') throw added.error
      }
      if (input.toChildren) {
        const propagated = await commands.bdLabelPropagate(
          cwd,
          issue.id,
          input.label
        )
        if (propagated.status !== 'ok') throw propagated.error
        // bd reports per-child failures in the payload, not the exit code.
        if (propagated.data.errors.length > 0) {
          throw new Error(propagated.data.errors.join('\n'))
        }
      }
      return null
    },
    onSuccess: () => {
      setDraft('')
      refetch()
    },
  })

  const removeMutation = useMutation({
    mutationFn: async (label: string) => {
      const result = await commands.bdLabelRemove(cwd, issue.id, label)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: () => refetch(),
  })

  const pending = addMutation.isPending || removeMutation.isPending
  const trimmed = draft.trim()
  const alreadyOnIssue = current.includes(trimmed)
  const toChildren = isEpic && propagate
  // An existing label can still be passed on to the children.
  const canAdd =
    trimmed.length > 0 && (!alreadyOnIssue || toChildren) && !pending

  // The `edit-issue-labels` command (palette) focuses the input.
  const handleRequest = useEffectEvent((issueId: string) => {
    if (issueId !== issue.id) return
    useUIStore.getState().clearIssueActionRequest()
    // A freshly mounted input takes the focus itself (autoFocus).
    if (adding) inputRef.current?.focus()
    else setAdding(true)
  })
  useEffect(
    () =>
      useUIStore.subscribe(state => {
        const request = state.issueActionRequest
        if (request?.kind === 'labels') handleRequest(request.issueId)
      }),
    []
  )

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (!canAdd) return
    removeMutation.reset()
    addMutation.mutate({ label: trimmed, toChildren, alreadyOnIssue })
  }

  const handleRemove = (label: string) => {
    if (pending) return
    addMutation.reset()
    removeMutation.mutate(label)
  }

  const error = addMutation.error ?? removeMutation.error

  return (
    <div data-testid="issue-labels-edit" style={containerStyle}>
      <div style={chipsStyle}>
        {current.length > 0 ? (
          <div data-testid="issue-labels" style={chipsStyle}>
            {current.map(label => (
              <LabelChip
                key={label}
                label={label}
                onRemove={() => handleRemove(label)}
                removeAriaLabel={t('beads.labelsEdit.remove', { label })}
                // The watcher can paint the new chip before `bd label add`
                // returns; a click then would be dropped silently
                // (Collier-4zg). Show the button as unavailable instead.
                removeDisabled={pending}
              />
            ))}
          </div>
        ) : null}
        {!adding ? (
          <button
            type="button"
            data-testid="issue-label-open"
            onClick={() => setAdding(true)}
            style={addLabelButtonStyle}
          >
            <Plus size={12} aria-hidden="true" />
            {t('beads.labelsEdit.open')}
          </button>
        ) : null}
      </div>

      {adding ? (
        <>
          <form
            data-testid="issue-label-add-form"
            onSubmit={handleSubmit}
            style={formStyle}
          >
            <input
              type="text"
              ref={inputRef}
              data-testid="issue-label-input"
              value={draft}
              onChange={e => setDraft(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Escape' && draft === '') {
                  // Fold the input; Escape on an empty field must not
                  // also close the drawer around it.
                  e.stopPropagation()
                  setAdding(false)
                }
              }}
              autoFocus
              placeholder={t('beads.labelsEdit.placeholder')}
              aria-label={t('beads.labelsEdit.inputAria')}
              list={suggestionsId}
              disabled={pending}
              autoComplete="off"
              spellCheck={false}
              style={{ ...inputStyle, flex: 1, minWidth: 0 }}
            />
            {/* Portalled to <body>: the `list` attribute resolves the id
            document-wide, and keeping the non-rendered <datalist> out
            of the drawer avoids WebKitWebDriver's "Cannot check the
            displayedness of a non-Element argument" on getText(). */}
            {createPortal(
              <datalist id={suggestionsId}>
                {suggestions.map(l => (
                  <option key={l} value={l} />
                ))}
              </datalist>,
              document.body
            )}
            <button
              type="submit"
              data-testid="issue-label-add"
              disabled={!canAdd}
              style={canAdd ? actionButtonStyle : buttonDisabledStyle}
            >
              {addMutation.isPending
                ? t('beads.labelsEdit.adding')
                : alreadyOnIssue && toChildren
                  ? t('beads.labelsEdit.addToChildren')
                  : t('beads.labelsEdit.add')}
            </button>
          </form>

          {isEpic ? (
            <label style={checkboxLabelStyle}>
              <input
                type="checkbox"
                data-testid="issue-label-propagate"
                checked={propagate}
                onChange={e => setPropagate(e.target.checked)}
                disabled={pending}
              />
              {t('beads.labelsEdit.propagate')}
            </label>
          ) : null}
        </>
      ) : null}

      {error ? (
        <div data-testid="issue-label-error" role="alert" style={errorBoxStyle}>
          {formatError(error, t('beads.labelsEdit.failed'))}
        </div>
      ) : null}
    </div>
  )
}

const containerStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[1],
}

const chipsStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  gap: space[1],
}

const addLabelButtonStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 2,
  paddingInline: space[2],
  paddingBlock: 1,
  borderWidth: 1,
  borderStyle: 'dashed',
  borderColor: palette.border,
  borderRadius: 'var(--radius)',
  backgroundColor: 'transparent',
  color: palette.textMuted,
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  cursor: 'pointer',
}

const formStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: space[2],
}

const checkboxLabelStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: space[1],
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
  cursor: 'pointer',
}
