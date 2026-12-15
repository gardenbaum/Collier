/**
 * DependencyListView — sectioned list of an issue's dependencies,
 * with inline add + remove. Replaces the Deps-tab placeholder in
 * `IssueDetailView` (T16b).
 *
 * Sections: one per `DependencyType` variant, in canonical order
 * (blocks, parent_child, conditional_blocks, waits_for, related,
 * tracks, discovered_from, caused_by, validates, supersedes), first
 * for the outgoing edges (what this issue depends on, from
 * `bd show`), then for the incoming edges (what depends on this
 * issue, from `bd dep list --direction up`). A section is rendered
 * only if it has at least one edge.
 *
 * Direction (Collier-njg): a `blocks` edge stored on this issue
 * means the *target blocks this issue*, so the outgoing section is
 * labelled "Blocked by"; the incoming `blocks` section is "Blocks".
 * Likewise outgoing parent-child is "Parent", incoming "Children".
 * The add form offers both directions for blocks and parent-child.
 *
 * Each row shows the target issue id (clickable → `onOpenIssue`) and
 * a `[X]` remove button. Tapping a row's id opens the target in
 * `IssueDetailView`; the parent's `onOpenIssue` callback (T16b's
 * `IssueDetailViewProps.onOpenIssue?: (id: string) => void`) drives
 * the navigation in Wave 8.
 *
 * The "Add dependency" form is inline, toggled by a single button.
 * When expanded, the user types a target issue id, picks a type from
 * a `<select>`, and submits. Cancel collapses the form and clears
 * the inputs. On success the dep list is refetched and the form
 * collapses automatically.
 *
 * State onion (per AGENTS.md):
 *   - Form open/close + draft state → `useState` (component-local)
 *   - Dep list query + add/remove mutations → TanStack Query
 *   - No Zustand needed.
 *
 * Hard-edged Bauhaus: mono only, hard edges, inline `style` with
 * design tokens. The brand colour is reserved for destructive + P0
 * per AC-14; this component never reaches for it. No animations, no
 * transitions, no shadow, no radius.
 *
 * Out of scope (T28, T29, T32, T33): tree view, graph view, cycle
 * detection, relates-to type. The T31 "remove" flow uses a single
 * click — no typed-identifier gate (deleting a dep is reversible
 * via `bd dep add`, and the per-edge impact is small).
 */
import {
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { commands } from '@/lib/tauri-bindings'
import type { Dependency, DependencyType } from '@/lib/bindings'
import { palette, space, type } from '@/lib/design-tokens'
import {
  actionButtonStyle,
  buttonStyle,
  iconButtonStyle,
  inputStyle,
  selectStyle,
} from '@/lib/form-styles'
import { formatError } from '@/lib/error-format'
import { CycleWarning } from './CycleWarning'

export interface DependencyListViewProps {
  /** Repository root. Passed to every command. */
  cwd: string
  /** The currently-displayed issue. Used as `from_id` for add and
   *  as the namespace key for the query. */
  issueId: string
  /** Fires when the user clicks a target issue id. The parent
   *  (`IssueDetailView` in T16b) navigates to that issue. */
  onOpenIssue: (id: string) => void
}

// ponytail: section order is fixed (deterministic rendering, no
// key churn). The English labels mirror the dep type names from the
// CLI help (`parent-child`, `waits-for`, …); other locales translate.
const SECTION_ORDER: { type: DependencyType; labelKey: string }[] = [
  { type: 'blocks', labelKey: 'beads.deps.type.blocks' },
  { type: 'parent_child', labelKey: 'beads.deps.type.parentChild' },
  {
    type: 'conditional_blocks',
    labelKey: 'beads.deps.type.conditionalBlocks',
  },
  { type: 'waits_for', labelKey: 'beads.deps.type.waitsFor' },
  { type: 'related', labelKey: 'beads.deps.type.related' },
  { type: 'tracks', labelKey: 'beads.deps.type.tracks' },
  { type: 'discovered_from', labelKey: 'beads.deps.type.discoveredFrom' },
  { type: 'caused_by', labelKey: 'beads.deps.type.causedBy' },
  { type: 'validates', labelKey: 'beads.deps.type.validates' },
  { type: 'supersedes', labelKey: 'beads.deps.type.supersedes' },
]

type Direction = 'out' | 'in'

/** Direction-aware labels for the two hierarchical types. Every
 *  other type keeps its plain name (outgoing) or gets the
 *  "(incoming)" suffix. */
const DIRECTED_LABEL_KEYS: Partial<
  Record<DependencyType, Record<Direction, string>>
> = {
  blocks: { out: 'beads.deps.out.blocks', in: 'beads.deps.in.blocks' },
  parent_child: {
    out: 'beads.deps.out.parentChild',
    in: 'beads.deps.in.parentChild',
  },
}

/** Add-form choices. `value` encodes direction and type; `in:` means
 *  the target becomes the source of the edge (the target depends on
 *  this issue). */
const ADD_OPTIONS: {
  value: string
  direction: Direction
  type: DependencyType
  labelKey: string
}[] = [
  {
    value: 'out:blocks',
    direction: 'out',
    type: 'blocks',
    labelKey: 'beads.deps.add.blockedBy',
  },
  {
    value: 'in:blocks',
    direction: 'in',
    type: 'blocks',
    labelKey: 'beads.deps.add.blocks',
  },
  {
    value: 'out:parent_child',
    direction: 'out',
    type: 'parent_child',
    labelKey: 'beads.deps.add.childOf',
  },
  {
    value: 'in:parent_child',
    direction: 'in',
    type: 'parent_child',
    labelKey: 'beads.deps.add.parentOf',
  },
  ...SECTION_ORDER.filter(
    ({ type }) => type !== 'blocks' && type !== 'parent_child'
  ).map(({ type, labelKey }) => ({
    value: `out:${type}`,
    direction: 'out' as const,
    type,
    labelKey,
  })),
]

const DEFAULT_ADD_OPTION = 'out:blocks'

function emptyGroups(): Record<DependencyType, Dependency[]> {
  return {
    blocks: [],
    parent_child: [],
    conditional_blocks: [],
    waits_for: [],
    related: [],
    tracks: [],
    discovered_from: [],
    caused_by: [],
    validates: [],
    supersedes: [],
  }
}

function groupByType(deps: Dependency[]): Record<DependencyType, Dependency[]> {
  const grouped = emptyGroups()
  for (const d of deps) grouped[d.dependency_type].push(d)
  return grouped
}

export function DependencyListView({
  cwd,
  issueId,
  onOpenIssue,
}: DependencyListViewProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()

  const depListQuery = useQuery({
    queryKey: ['beads', 'depList', cwd, issueId],
    queryFn: async () => {
      const result = await commands.bdDepList(cwd, issueId)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })

  // Incoming edges. `bd show` (bd 1.4.0) only reports
  // `dependent_count`, so these need their own call.
  const dependentsQuery = useQuery({
    queryKey: ['beads', 'dependents', cwd, issueId],
    queryFn: async () => {
      const result = await commands.bdDepDependents(cwd, issueId)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })

  const invalidate = () => {
    queryClient.invalidateQueries({
      queryKey: ['beads', 'depList', cwd, issueId],
    })
    queryClient.invalidateQueries({
      queryKey: ['beads', 'dependents', cwd, issueId],
    })
    // ponytail: also invalidate `show` because the dep count lives
    // on the issue itself (`dependency_count` / `dependent_count`).
    // Cheap, no-op if the issue isn't on screen.
    queryClient.invalidateQueries({
      queryKey: ['beads', 'show', cwd, issueId],
    })
  }

  const removeMutation = useMutation({
    mutationFn: async (edge: { otherId: string; direction: Direction }) => {
      // An incoming edge is stored on the other issue.
      const [fromId, toId] =
        edge.direction === 'out'
          ? [issueId, edge.otherId]
          : [edge.otherId, issueId]
      const result = await commands.bdDepRemove(cwd, fromId, toId)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: () => invalidate(),
  })

  const addMutation = useMutation({
    mutationFn: async (input: {
      targetId: string
      direction: Direction
      depType: DependencyType
    }) => {
      const [fromId, toId] =
        input.direction === 'out'
          ? [issueId, input.targetId]
          : [input.targetId, issueId]
      const result = await commands.bdDepAdd(cwd, fromId, toId, input.depType)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: () => invalidate(),
  })

  const [addOpen, setAddOpen] = useState(false)
  const [targetDraft, setTargetDraft] = useState('')
  const [addOptionDraft, setAddOptionDraft] = useState(DEFAULT_ADD_OPTION)

  const handleAddSubmit = (e: FormEvent) => {
    e.preventDefault()
    const trimmed = targetDraft.trim()
    if (trimmed.length === 0 || addMutation.isPending) return
    const option =
      ADD_OPTIONS.find(o => o.value === addOptionDraft) ?? ADD_OPTIONS[0]
    if (!option) return
    addMutation.mutate(
      {
        targetId: trimmed,
        direction: option.direction,
        depType: option.type,
      },
      {
        onSuccess: () => {
          setTargetDraft('')
          setAddOptionDraft(DEFAULT_ADD_OPTION)
          setAddOpen(false)
        },
      }
    )
  }

  const handleAddCancel = () => {
    setAddOpen(false)
    setTargetDraft('')
    setAddOptionDraft(DEFAULT_ADD_OPTION)
  }

  const handleRemove = (otherId: string, direction: Direction) => {
    if (removeMutation.isPending) return
    removeMutation.mutate({ otherId, direction })
  }

  if (depListQuery.isLoading) {
    return (
      <div data-testid="deps-loading" style={messageStyle}>
        {t('beads.deps.loading')}
      </div>
    )
  }
  if (depListQuery.isError) {
    return (
      <div data-testid="deps-error" style={messageStyle} role="alert">
        {formatError(depListQuery.error)}
      </div>
    )
  }

  const deps = depListQuery.data ?? []
  // Incoming edges load separately; until they arrive (or if the call
  // fails) the outgoing sections still render. A failed call shows
  // its own error instead of reading as "no dependencies"
  // (Collier-753).
  const dependents = dependentsQuery.data ?? []
  const dependentsFailed = dependentsQuery.isError
  // `bd dep add` rejects an edge that would close a cycle; show that
  // as the cycle banner rather than a generic failure (Collier-97l).
  const addError = addMutation.isError
    ? formatError(addMutation.error, t('beads.deps.actionFailed'))
    : null
  const addVariables = addMutation.variables
  const cycleRejected =
    addError !== null && addVariables !== undefined && /cycle/i.test(addError)
  const cycleMessage =
    cycleRejected && addVariables
      ? addVariables.direction === 'out'
        ? `${issueId} → ${addVariables.targetId} → … → ${issueId}`
        : `${addVariables.targetId} → ${issueId} → … → ${addVariables.targetId}`
      : ''

  const sectionLabel = (
    type: DependencyType,
    direction: Direction,
    plainKey: string
  ): string => {
    const directed = DIRECTED_LABEL_KEYS[type]
    if (directed) return t(directed[direction])
    return direction === 'out'
      ? t(plainKey)
      : t('beads.deps.in.other', { type: t(plainKey) })
  }

  const renderSections = (
    edges: Dependency[],
    direction: Direction
  ): ReactNode => {
    const grouped = groupByType(edges)
    return SECTION_ORDER.map(({ type, labelKey }) => {
      const rows = grouped[type]
      if (rows.length === 0) return null
      const label = sectionLabel(type, direction, labelKey)
      const suffix = direction === 'out' ? type : `in-${type}`
      const sectionId = `deps-section-${suffix}`
      return (
        <section
          key={`${direction}:${type}`}
          data-testid={sectionId}
          data-section-type={type}
          data-direction={direction}
          style={sectionStyle}
        >
          <h3
            data-testid={`deps-section-heading-${suffix}`}
            style={sectionHeadingStyle}
          >
            {label} ({rows.length})
          </h3>
          <ul style={listStyle}>
            {rows.map(d => (
              <li
                key={`${d.dependency_type}:${d.dependency_id}`}
                data-testid="dep-row"
                data-dep-type={d.dependency_type}
                data-direction={direction}
                data-target-id={d.dependency_id}
                style={rowStyle}
              >
                <button
                  type="button"
                  data-testid="dep-target-id"
                  onClick={() => onOpenIssue(d.dependency_id)}
                  style={targetButtonStyle}
                  aria-label={t('beads.deps.openIssue', {
                    id: d.dependency_id,
                  })}
                >
                  {d.dependency_id}
                </button>
                <button
                  type="button"
                  data-testid="dep-remove"
                  onClick={() => handleRemove(d.dependency_id, direction)}
                  disabled={removeMutation.isPending}
                  style={removeButtonStyle}
                  aria-label={t('beads.deps.remove', {
                    type: label,
                    id: d.dependency_id,
                  })}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        </section>
      )
    })
  }

  return (
    <div data-testid="deps-tab" style={containerStyle}>
      {deps.length === 0 && dependents.length === 0 && !dependentsFailed ? (
        <div data-testid="deps-empty" style={messageStyle}>
          {t('beads.deps.empty')}
        </div>
      ) : null}

      {renderSections(deps, 'out')}
      {renderSections(dependents, 'in')}
      {dependentsFailed ? (
        <div
          data-testid="deps-dependents-error"
          style={errorBoxStyle}
          role="alert"
        >
          {formatError(dependentsQuery.error, t('beads.deps.dependentsFailed'))}
        </div>
      ) : null}

      <hr style={dividerStyle} />

      {addOpen ? (
        <form
          data-testid="dep-add-form"
          onSubmit={handleAddSubmit}
          style={addFormStyle}
        >
          <label style={addLabelStyle}>
            {t('beads.deps.targetId')}
            <input
              type="text"
              data-testid="dep-add-target-id"
              value={targetDraft}
              onChange={e => setTargetDraft(e.target.value)}
              placeholder="beads-42"
              disabled={addMutation.isPending}
              style={inputStyle}
              autoComplete="off"
              spellCheck={false}
              aria-label={t('beads.deps.targetId')}
            />
          </label>
          <label style={addLabelStyle}>
            {t('beads.deps.typeLabel')}
            <select
              data-testid="dep-add-type"
              value={addOptionDraft}
              onChange={e => setAddOptionDraft(e.target.value)}
              disabled={addMutation.isPending}
              style={selectStyle}
              aria-label={t('beads.deps.typeAria')}
            >
              {ADD_OPTIONS.map(({ value, labelKey }) => (
                <option key={value} value={value}>
                  {t(labelKey)}
                </option>
              ))}
            </select>
          </label>
          <div style={addActionsStyle}>
            <button
              type="button"
              data-testid="dep-add-cancel"
              onClick={handleAddCancel}
              disabled={addMutation.isPending}
              style={actionButtonStyle}
            >
              {t('beads.common.cancel')}
            </button>
            <button
              type="submit"
              data-testid="dep-add-submit"
              disabled={
                addMutation.isPending || targetDraft.trim().length === 0
              }
              style={
                addMutation.isPending || targetDraft.trim().length === 0
                  ? submitButtonDisabledStyle
                  : submitButtonStyle
              }
            >
              {addMutation.isPending
                ? t('beads.deps.adding')
                : t('beads.deps.add')}
            </button>
          </div>
        </form>
      ) : (
        <button
          type="button"
          data-testid="dep-add-toggle"
          onClick={() => setAddOpen(true)}
          style={addToggleStyle}
        >
          {t('beads.deps.addToggle')}
        </button>
      )}

      {cycleRejected ? (
        <CycleWarning
          message={cycleMessage}
          onDismiss={() => addMutation.reset()}
        />
      ) : addError !== null ? (
        <div data-testid="dep-add-error" style={errorBoxStyle} role="alert">
          {addError}
        </div>
      ) : null}
    </div>
  )
}

const containerStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[3],
}

const messageStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.sm,
  color: palette.textMuted,
  padding: space[2],
}

const sectionStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[1],
}

const sectionHeadingStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  fontWeight: type.fontWeight.bold,
  textTransform: 'uppercase',
  letterSpacing: 0.4,
  color: palette.textMuted,
  margin: 0,
  padding: 0,
}

const listStyle: CSSProperties = {
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: space[1],
}

const rowStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: space[2],
  backgroundColor: palette.surface,
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: palette.border,
  paddingInline: space[2],
  paddingBlock: space[1],
}

const targetButtonStyle: CSSProperties = {
  fontFamily: 'ui-monospace, SFMono-Regular, monospace',
  fontSize: type.fontSize.sm,
  color: palette.textPrimary,
  backgroundColor: palette.bg,
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: palette.borderStrong,
  paddingInline: space[2],
  paddingBlock: space[1],
  cursor: 'pointer',
  flex: 1,
  textAlign: 'start',
}

const removeButtonStyle = iconButtonStyle

const dividerStyle: CSSProperties = {
  border: 'none',
  borderTop: `1px solid ${palette.border}`,
  margin: 0,
}

const addToggleStyle: CSSProperties = {
  ...buttonStyle,
  alignSelf: 'flex-start',
}

const addFormStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[2],
  backgroundColor: palette.surface,
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: palette.borderStrong,
  padding: space[3],
}

const addLabelStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[1],
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  fontWeight: type.fontWeight.medium,
  textTransform: 'uppercase',
  letterSpacing: 0.4,
  color: palette.textMuted,
}

const addActionsStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: space[2],
}

const submitButtonStyle = actionButtonStyle

const submitButtonDisabledStyle: CSSProperties = {
  ...actionButtonStyle,
  color: palette.textMuted,
  borderColor: palette.border,
  cursor: 'not-allowed',
}

const errorBoxStyle: CSSProperties = {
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
