/**
 * InlineIssueEdit — clickable status / priority / assignee cells for
 * the issue list and the issue detail header. Spec M1 R3.
 *
 * ponytail: three sibling subcomponents share one mutation hook
 * (`useIssueFieldUpdate`, from `@/hooks/useIssueFieldUpdate`) so
 * the optimistic-update + reconcile-via-watcher pattern lives
 * in one place. The pattern is:
 *
 *   1. User picks a new value in the dropdown.
 *   2. The hook computes the list row the user should see and
 *      sends it with the write. Rust shows it at once as a watcher
 *      batch (the "optimistic" half); the cached detail
 *      (`['beads', 'show', cwd, issueId]`, if mounted) is patched
 *      in place.
 *   3. The `bd update` Tauri command runs in the background. On
 *      success Rust shows bd's answer and the hook puts it into the
 *      detail. On error Rust shows the confirmed row again, the
 *      hook reverts the detail and toasts a message.
 *
 * Each subcomponent renders the existing badge / pill (StatusPill,
 * PriorityDot, TypeIcon) plus an `<select>` overlay that's invisible
 * until the user activates it. We could swap the badge for the
 * native control directly, but doing so:
 *   - loses the badge styling (color-coded status / priority dots
 *     are the visual identity of the issue row)
 *   - prevents inline display in the cell — native `<select>` is
 *     block-level and wider than the badge it replaces
 *   - drops the hover affordance the user needs to discover the
 *     control is interactive
 *
 * So we keep the badge as the visible cell content and overlay a
 * transparent `<select>` on hover. The native control is still
 * keyboard-accessible (Tab focuses the cell, arrow keys change the
 * value, Enter/Space confirm) and the badge's data-testid /
 * data-status / data-priority attributes are unchanged so all
 * existing selectors keep working.
 *
 * State onion (per AGENTS.md):
 *   - Local "menu open" hover state → `useState` (component-local)
 *   - Optimistic cache patch → TanStack Query `queryClient`
 *   - `bd update` IPC call → TanStack Query `useMutation`
 *   - No Zustand needed.
 *
 * Hard-edged Bauhaus: mono only, hard edges, inline `style` with
 * design tokens. The brand colour is reserved for destructive + P0
 * per AC-14; this component never reaches for it. No animations,
 * no transitions, no shadow, no radius.
 */
import { useState, type CSSProperties } from 'react'
import { toast } from 'sonner'
import { useTranslation } from 'react-i18next'
import { useAssigneeFacets } from '@/hooks/useIssueFacets'
import type { UpdateInput } from '@/lib/bindings'
import type { IssuePriority, IssueRow } from '@/lib/tauri-bindings'
import { useStatusCatalog } from '@/hooks/useStatusCatalog'
import { useIssueFieldUpdate } from '@/hooks/useIssueFieldUpdate'
import { palette, radius, space, type } from '@/lib/design-tokens'
import { statusLabel } from '@/lib/issue-labels'
import { PriorityDot } from './badges/PriorityDot'
import { StatusPill } from './badges/StatusPill'
import { PRIORITIES } from './beads-enums'
import { priorityToLabel } from './priority-label'

// Status set comes from `useStatusCatalog` (which reads
// `bd statuses --json`) — the M6 contract. Hardcoding the 5
// built-ins here would silently drop any custom status a
// workspace has configured (`bd config set status.custom`).

/** The fields the three cells show and patch. */
type EditableFields = Pick<IssueRow, 'id' | 'status' | 'priority' | 'assignee'>

/** Common base shape for the three inline-editable cells. */
interface InlineCellBaseProps {
  /** Repository root — passed to `commands.bdUpdate`. */
  cwd: string
  /** The issue being edited. The current cell value is read from
   *  this prop; the optimistic patch writes back into the
   *  TanStack Query cache so all consumers see the change. A list
   *  row or the drawer's detail: the cells read only these fields. */
  issue: EditableFields
  /**
   * When true, swallow click / mousedown / keydown events on the
   * inline control so they don't bubble up to a parent
   * `role="button"` row. The issue-list row uses a button-like
   * div as its outer surface; without this guard, clicking the
   * native select to open its dropdown would also fire the row's
   * "open detail" handler. Set this to true when embedding the
   * cell inside a clickable row.
   */
  swallowHostEvents?: boolean
}

/**
 * The three cells (status / priority / assignee) share a single
 * mutation hook, [`useIssueFieldUpdate`], which owns the
 * optimistic-patch lifecycle. They differ only in:
 *
 *   1. which `UpdateInput` key they set (`status` / `priority` /
 *      `assignee`) and
 *   2. which key they patch on the cached row and detail (`status` /
 *      `priority` / `assignee`).
 *
 * The `Field` discriminated union below is the typed payload
 * for that shared hook: each cell constructs the matching
 * variant in its `handleChange`, then `.mutate(field)` it. The
 * `buildFieldInput` / `applyFieldToIssue` pair translates the
 * typed payload into the two asymmetric shapes, and the
 * [`useInlineFieldMutation`] wrapper closes over both so each
 * cell's call site collapses to a single `useInlineFieldMutation(
 * cwd, issue.id)` line.
 *
 * Optimistic update strategy: see `useIssueFieldUpdate`. The list
 * row belongs to Rust (it arrives as a watcher batch); the hook only
 * patches the detail drawer (`['beads', 'show', cwd, issueId]`) and
 * reverts it on a mutation error.
 */
type Field =
  | { kind: 'status'; value: string }
  | { kind: 'priority'; value: IssuePriority }
  | { kind: 'assignee'; value: string | null }

/**
 * Translate a `Field` into the minimal-diff `UpdateInput` that
 * bd writes. Only the field the user just changed is set;
 * sending the full struct would cause the CLI to write a
 * no-op history entry for every unchanged field.
 */
function buildFieldInput(field: Field): UpdateInput {
  const input: UpdateInput = {}
  switch (field.kind) {
    case 'status':
      input.status = field.value
      break
    case 'priority':
      input.priority = field.value
      break
    case 'assignee':
      // ponytail: empty string means "unassign" per the
      // bindings contract (UpdateInput.assignee: Option<String>,
      // Some("") is treated as "not set" — `bd update --assignee ""`
      // would error on bd). null sends an explicit unassign.
      input.assignee = field.value ?? ''
      break
  }
  return input
}

/**
 * Translate a `Field` into the matching field on the cached
 * list row or detail. Note the rename: `assignee` on the Input side maps
 * to `assignee` on the Issue side (Collier-385: `owner` is the
 * creator, not the assignee).
 */
function applyFieldToIssue<T extends EditableFields>(
  issue: T,
  field: Field
): T {
  switch (field.kind) {
    case 'status':
      return { ...issue, status: field.value }
    case 'priority':
      return { ...issue, priority: field.value }
    case 'assignee':
      return { ...issue, assignee: field.value }
  }
}

/**
 * Thin wrapper around [`useIssueFieldUpdate`] that closes over
 * the field-specific `buildFieldInput` / `applyFieldToIssue`
 * callbacks and the diagnostic labels, so each cell's call
 * site is a single line. The generic `Field` payload still
 * travels through the wrapper so each cell's `.mutate(...)`
 * call stays typed.
 */
function useInlineFieldMutation(cwd: string, issueId: string) {
  const { t } = useTranslation()
  return useIssueFieldUpdate<Field>({
    cwd,
    issueId,
    buildInput: buildFieldInput,
    applyToRow: applyFieldToIssue,
    applyToIssue: applyFieldToIssue,
    errorLogMessage: 'inline issue edit failed',
    errorFallback: t('beads.common.updateFailed'),
  })
}

interface InlineStatusEditProps extends InlineCellBaseProps {
  /** Optional className for the wrapper. */
  className?: string
  /** Show the status name beside the dot (list rows, the property grid). */
  withLabel?: boolean
}

/**
 * InlineStatusEdit — clickable status cell.
 *
 * Renders the existing `<StatusPill>` plus a transparent native
 * `<select>` overlay. The overlay is keyboard-focusable, has the
 * same `data-testid` as the pill (so existing E2E selectors keep
 * working), and forwards `change` events to the shared mutation
 * hook. Row click is NOT swallowed — the `<select>` is a sibling
 * element under the row rather than a child of the row's
 * `<button>`-like surface; see IssueListView for the propagation
 * handling.
 */
export function InlineStatusEdit({
  cwd,
  issue,
  className,
  swallowHostEvents,
  withLabel = false,
}: InlineStatusEditProps) {
  const { t } = useTranslation()
  const mutation = useInlineFieldMutation(cwd, issue.id)
  const [hovered, setHovered] = useState(false)
  const guard = hostGuardProps(swallowHostEvents)
  const statusCatalog = useStatusCatalog(cwd)

  // ponytail: native <select> inside a CSS-grid row can stretch
  // beyond the cell — we cap it to the cell width and let the
  // visible pill sit in the same box. The select is absolutely
  // positioned at 0/0 with width:100% so it covers the pill on
  // hover; opacity 0 keeps the pill visible by default.
  const handleChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    // Not `disabled` while a write runs: disabling the focused select
    // would drop keyboard focus to the page (Work-01). A change made
    // meanwhile is ignored; the controlled value snaps back.
    if (mutation.isPending) return
    const next = e.target.value
    if (next === issue.status) return
    // Toast only once bd confirmed the write; a failed write already
    // gets an error toast from the hook (Collier-mnx).
    mutation.mutate(
      { kind: 'status', value: next },
      {
        onSuccess: () =>
          toast.success(
            t('beads.inlineEdit.statusChanged', {
              id: issue.id,
              status: statusLabel(t, next),
            })
          ),
      }
    )
  }

  return (
    <span
      data-testid="inline-status-edit"
      className={className}
      style={wrapperStyle}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      {...guard}
    >
      <StatusPill status={issue.status} />
      {withLabel ? (
        <span style={statusLabelStyle}>{statusLabel(t, issue.status)}</span>
      ) : null}
      <select
        data-testid="inline-status-select"
        data-status={issue.status}
        aria-label={t('beads.inlineEdit.changeStatus')}
        value={issue.status}
        onChange={handleChange}
        aria-disabled={mutation.isPending}
        style={{
          ...selectOverlayStyle,
          opacity: hovered || mutation.isPending ? 1 : 0,
        }}
      >
        {statusCatalog.statusNames.map(s => (
          <option key={s} value={s}>
            {statusLabel(t, s)}
          </option>
        ))}
      </select>
      {mutation.isPending ? (
        <span data-testid="inline-status-pending" style={pendingBadgeStyle}>
          …
        </span>
      ) : null}
    </span>
  )
}

interface InlinePriorityEditProps extends InlineCellBaseProps {
  className?: string
}

/**
 * InlinePriorityEdit — clickable priority cell. Same pattern as
 * InlineStatusEdit: the existing `<PriorityDot>` stays visible and
 * a native `<select>` overlays on hover.
 */
export function InlinePriorityEdit({
  cwd,
  issue,
  className,
  swallowHostEvents,
}: InlinePriorityEditProps) {
  const { t } = useTranslation()
  const mutation = useInlineFieldMutation(cwd, issue.id)
  const [hovered, setHovered] = useState(false)
  const guard = hostGuardProps(swallowHostEvents)

  const handleChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    // Not `disabled` while a write runs: disabling the focused select
    // would drop keyboard focus to the page (Work-01). A change made
    // meanwhile is ignored; the controlled value snaps back.
    if (mutation.isPending) return
    // The <option value> is the priority as a decimal string.
    const next = Number(e.target.value) as IssuePriority
    if (next === issue.priority) return
    mutation.mutate(
      { kind: 'priority', value: next },
      {
        onSuccess: () =>
          toast.success(
            t('beads.inlineEdit.priorityChanged', {
              id: issue.id,
              priority: next,
            })
          ),
      }
    )
  }

  return (
    <span
      data-testid="inline-priority-edit"
      className={className}
      style={wrapperStyle}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      {...guard}
    >
      <PriorityDot priority={issue.priority} />
      <select
        data-testid="inline-priority-select"
        data-priority={issue.priority}
        aria-label={t('beads.inlineEdit.changePriority')}
        value={issue.priority}
        onChange={handleChange}
        aria-disabled={mutation.isPending}
        style={{
          ...selectOverlayStyle,
          opacity: hovered || mutation.isPending ? 1 : 0,
        }}
      >
        {PRIORITIES.map(p => (
          <option key={p} value={p}>
            {priorityToLabel(p)}
          </option>
        ))}
      </select>
      {mutation.isPending ? (
        <span data-testid="inline-priority-pending" style={pendingBadgeStyle}>
          …
        </span>
      ) : null}
    </span>
  )
}

interface InlineAssigneeEditProps extends InlineCellBaseProps {
  className?: string
}

/**
 * InlineAssigneeEdit — clickable assignee cell. Shows the current
 * assignee (or an em-dash for unassigned) plus a native `<select>`
 * overlay. The dropdown lists the workspace's assignees, derived
 * from the shared issue dataset (`useAssigneeFacets`, the same source
 * as the sidebar), with an explicit "(unassigned)" option first.
 */
export function InlineAssigneeEdit({
  cwd,
  issue,
  className,
  swallowHostEvents,
}: InlineAssigneeEditProps) {
  const { t } = useTranslation()
  const mutation = useInlineFieldMutation(cwd, issue.id)
  const [hovered, setHovered] = useState(false)
  const guard = hostGuardProps(swallowHostEvents)

  // The option list is counted from the cached issue list, so it
  // costs no extra bd call and follows the watcher's patches.
  const assigneesQuery = useAssigneeFacets(cwd)

  const handleChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    // Not `disabled` while a write runs: disabling the focused select
    // would drop keyboard focus to the page (Work-01). A change made
    // meanwhile is ignored; the controlled value snaps back.
    if (mutation.isPending) return
    const raw = e.target.value
    // ponytail: the special sentinel `__unassigned__` means "no
    // assignee". We send `null` to bd (which writes an empty
    // assignee). Native selects can't represent null cleanly, so
    // a sentinel string in the option list is the canonical
    // workaround.
    const next = raw === '__unassigned__' ? null : raw
    if (next === (issue.assignee ?? null)) return
    mutation.mutate(
      { kind: 'assignee', value: next },
      {
        onSuccess: () =>
          toast.success(
            t('beads.inlineEdit.assigneeChanged', {
              id: issue.id,
              assignee: next ?? t('beads.inlineEdit.unassigned'),
            })
          ),
      }
    )
  }

  const currentValue = issue.assignee ?? '__unassigned__'
  // The assignee catalog is derived from `bd list` (open issues
  // only), so the assignee of a closed or otherwise unlisted issue can
  // be missing from it. A controlled <select> whose value matches no
  // option silently shows the first option ("(unassigned)"), which
  // would misreport the assignee and let a no-op save unassign it.
  // Always offer the current assignee as an option.
  const knownAssignees = (assigneesQuery.data ?? []).map(a => a.assignee)
  const assigneeOptions =
    issue.assignee && !knownAssignees.includes(issue.assignee)
      ? [issue.assignee, ...knownAssignees]
      : knownAssignees

  return (
    <span
      data-testid="inline-assignee-edit"
      data-assignee={issue.assignee ?? ''}
      className={className}
      style={wrapperStyle}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      {...guard}
    >
      <span style={assigneeTextStyle}>
        {issue.assignee ?? <span style={unassignedStyle}>—</span>}
      </span>
      <select
        data-testid="inline-assignee-select"
        aria-label={t('beads.inlineEdit.changeAssignee')}
        value={currentValue}
        onChange={handleChange}
        disabled={assigneesQuery.isLoading}
        aria-disabled={mutation.isPending}
        style={{
          ...selectOverlayStyle,
          opacity: hovered || mutation.isPending ? 1 : 0,
        }}
      >
        <option value="__unassigned__">
          {t('beads.inlineEdit.unassignedOption')}
        </option>
        {assigneeOptions.map(name => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
      {mutation.isPending ? (
        <span data-testid="inline-assignee-pending" style={pendingBadgeStyle}>
          …
        </span>
      ) : null}
    </span>
  )
}

// ponytail: shared styles for the three cells. The wrapper is
// `position: relative` so the absolutely-positioned <select> overlay
// sits inside it without leaking into siblings. Width is constrained
// so the overlay matches the visible badge width.

const statusLabelStyle: CSSProperties = {
  marginLeft: 6,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  minWidth: 0,
}

const wrapperStyle: CSSProperties = {
  position: 'relative',
  display: 'inline-flex',
  alignItems: 'center',
  minWidth: 0,
  maxWidth: '100%',
}

/**
 * Host-event handlers for the inline-edit cells. When the cell is
 * embedded inside a clickable row (the issue list), clicking the
 * native `<select>` to open its dropdown would also fire the row's
 * "open detail" handler. Stopping propagation on click + mousedown
 * + keydown prevents that — the inline edit captures the event,
 * the row stays inert.
 *
 * ponytail: the eslint rule forbids empty `() => {}` arrow
 * functions; `e.stopPropagation()` is a real call, so the linter
 * is happy.
 */
function hostGuardProps(swallow: boolean | undefined): {
  onClick: (e: React.MouseEvent) => void
  onMouseDown: (e: React.MouseEvent) => void
  onKeyDown: (e: React.KeyboardEvent) => void
} {
  return {
    onClick: e => {
      if (swallow) e.stopPropagation()
    },
    onMouseDown: e => {
      if (swallow) e.stopPropagation()
    },
    onKeyDown: e => {
      if (swallow) e.stopPropagation()
    },
  }
}

const selectOverlayStyle: CSSProperties = {
  position: 'absolute',
  top: 0,
  left: 0,
  width: '100%',
  height: '100%',
  padding: 0,
  margin: 0,
  border: 0,
  background: 'transparent',
  font: 'inherit',
  color: 'inherit',
  cursor: 'pointer',
  outline: 'none',
  appearance: 'none',
  WebkitAppearance: 'none',
  MozAppearance: 'none',
  transition: 'opacity 80ms linear',
}

const assigneeTextStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  maxWidth: '100%',
}

const unassignedStyle: CSSProperties = {
  color: palette.textMuted,
}

const pendingBadgeStyle: CSSProperties = {
  marginInlineStart: space[1],
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
  borderRadius: radius.sm,
}
