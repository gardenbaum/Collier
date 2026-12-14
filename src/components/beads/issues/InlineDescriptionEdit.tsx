/**
 * InlineDescriptionEdit — click-to-edit description field for the
 * Issue detail drawer. Spec M1 R4.
 *
 * ponytail: distinct from the sibling InlineIssueEdit cells (status /
 * priority / assignee) in two ways:
 *
 *   1. Free-form text, not a constrained enum. The mutation sends
 *      `UpdateInput { description: string }` (trimmed; a cleared
 *      description is sent as `""`, which bd treats as "clear") via
 *      `commands.bdUpdate`.
 *
 *   2. Click-to-edit, not hover-to-edit. Multi-line descriptions
 *      would overflow the badge-overlay pattern, so we use a
 *      dedicated "Edit" affordance that toggles into a textarea +
 *      Save / Cancel row. The textarea is the single source of
 *      truth while editing; on Save we mutate, on Cancel we throw
 *      the draft away.
 *
 * Optimistic-update strategy mirrors `useInlineUpdate` from
 * `InlineIssueEdit.tsx`:
 *
 *   1. On mutate, cancel any in-flight refetch for the list and
 *      show caches, snapshot both, then patch both with the new
 *      description. The UI re-renders with the new text instantly.
 *   2. The `bd update` Tauri command runs in the background. On
 *      success, `onSuccess` patches the list/show caches with the
 *      returned issue; the watcher's targeted `beads-issue-updated`
 *      event (handled by `useBeadsRealtimeSync`) confirms it. On
 *      error, we revert the cache patches and toast a message.
 *
 * State onion (per AGENTS.md):
 *   - Local "editing / draft" state → `useState` (component-local)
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
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { Issue } from '@/lib/bindings'
import { useIssueFieldUpdate } from '@/hooks/useIssueFieldUpdate'
import { formatError } from '@/lib/error-format'
import { palette, space, type } from '@/lib/design-tokens'
import { primaryButtonStyle, textareaStyle } from '@/lib/form-styles'

export interface InlineDescriptionEditProps {
  /** Repository root — passed to `commands.bdUpdate`. */
  cwd: string
  /** The issue whose description is being edited. The current
   *  description is read from this prop; the optimistic patch
   *  writes back into the TanStack Query cache so every consumer
   *  (the list, the detail drawer, anything else) sees the change
   *  immediately. */
  issue: Issue
}

/**
 * The mutation hook for description edits is
 * [`useIssueFieldUpdate`](@/hooks/useIssueFieldUpdate), which
 * owns the optimistic-patch lifecycle (cancel both caches,
 * snapshot them, patch both, revert on error, reconcile on
 * success) — the same machinery used by the three
 * `InlineIssueEdit` cells. We supply two short callbacks:
 * `buildInput` translates the `string | null` payload into a
 * minimal-diff `UpdateInput` (only `description` set, no other
 * fields), and `applyToIssue` patches the matching field on
 * the cached `Issue`.
 *
 * ponytail: optimistic-update strategy. We patch the two caches
 * the user might be looking at:
 *   - `['beads', 'list', cwd]` — the issue list. Patching this
 *     keeps the rendered rows in sync immediately.
 *   - `['beads', 'show', cwd, issueId]` — the detail drawer.
 *     Patching this keeps the description we are editing from
 *     snapping back to the server value while the mutation is
 *     in flight.
 *
 * The watcher tick (which always fires after a successful bd
 * write) will refetch both caches and confirm the optimistic
 * value. On mutation error, the hook reverts the patch and
 * toasts `formatError(err)`.
 */
/**
 * The four free-text fields of an issue that the drawer edits the
 * same way (Collier-3rb). `issueKey` is the field on the cached
 * `Issue`, `inputKey` the matching `UpdateInput` key (camelCase on
 * the bindings side) and `keys` the per-field strings. The field
 * name prefixes the test ids.
 */
export type TextFieldKind = 'description' | 'notes' | 'design' | 'acceptance'

interface TextFieldConfig {
  issueKey: 'description' | 'notes' | 'design' | 'acceptance_criteria'
  inputKey: 'description' | 'notes' | 'design' | 'acceptanceCriteria'
  /** Full i18n keys, spelled out so the locale-key test can see them. */
  keys: Record<
    | 'title'
    | 'add'
    | 'edit'
    | 'editAria'
    | 'empty'
    | 'placeholder'
    | 'saved'
    | 'saveFailed',
    string
  >
}

const TEXT_FIELDS: Record<TextFieldKind, TextFieldConfig> = {
  description: {
    issueKey: 'description',
    inputKey: 'description',
    keys: {
      title: 'beads.descriptionEdit.title',
      add: 'beads.descriptionEdit.add',
      edit: 'beads.descriptionEdit.edit',
      editAria: 'beads.descriptionEdit.editAria',
      empty: 'beads.descriptionEdit.empty',
      placeholder: 'beads.descriptionEdit.placeholder',
      saved: 'beads.descriptionEdit.saved',
      saveFailed: 'beads.descriptionEdit.saveFailed',
    },
  },
  notes: {
    issueKey: 'notes',
    inputKey: 'notes',
    keys: {
      title: 'beads.fieldEdit.notes.title',
      add: 'beads.fieldEdit.notes.add',
      edit: 'beads.fieldEdit.notes.edit',
      editAria: 'beads.fieldEdit.notes.editAria',
      empty: 'beads.fieldEdit.notes.empty',
      placeholder: 'beads.fieldEdit.notes.placeholder',
      saved: 'beads.fieldEdit.notes.saved',
      saveFailed: 'beads.fieldEdit.notes.saveFailed',
    },
  },
  design: {
    issueKey: 'design',
    inputKey: 'design',
    keys: {
      title: 'beads.fieldEdit.design.title',
      add: 'beads.fieldEdit.design.add',
      edit: 'beads.fieldEdit.design.edit',
      editAria: 'beads.fieldEdit.design.editAria',
      empty: 'beads.fieldEdit.design.empty',
      placeholder: 'beads.fieldEdit.design.placeholder',
      saved: 'beads.fieldEdit.design.saved',
      saveFailed: 'beads.fieldEdit.design.saveFailed',
    },
  },
  acceptance: {
    issueKey: 'acceptance_criteria',
    inputKey: 'acceptanceCriteria',
    keys: {
      title: 'beads.fieldEdit.acceptance.title',
      add: 'beads.fieldEdit.acceptance.add',
      edit: 'beads.fieldEdit.acceptance.edit',
      editAria: 'beads.fieldEdit.acceptance.editAria',
      empty: 'beads.fieldEdit.acceptance.empty',
      placeholder: 'beads.fieldEdit.acceptance.placeholder',
      saved: 'beads.fieldEdit.acceptance.saved',
      saveFailed: 'beads.fieldEdit.acceptance.saveFailed',
    },
  },
}

/** Normalise the current value for equality checks.
 *  Treats null, undefined, and empty string as the same "no
 *  value" state — bd and the bindings disagree on the
 *  representation but they're all equivalent to the user. */
function normaliseDescription(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const trimmed = value.trim()
  return trimmed.length === 0 ? null : trimmed
}

export function InlineDescriptionEdit({
  cwd,
  issue,
}: InlineDescriptionEditProps) {
  return <InlineTextFieldEdit cwd={cwd} issue={issue} field="description" />
}

export interface InlineTextFieldEditProps extends InlineDescriptionEditProps {
  field: TextFieldKind
  /** Render a small heading above the value (used for the
   *  secondary fields; the description has none). */
  showHeading?: boolean
}

export function InlineTextFieldEdit({
  cwd,
  issue,
  field,
  showHeading = false,
}: InlineTextFieldEditProps) {
  const { t } = useTranslation()
  const cfg = TEXT_FIELDS[field]
  const k = (key: keyof TextFieldConfig['keys']) => t(cfg.keys[key])
  const mutation = useIssueFieldUpdate<string | null>({
    cwd,
    issueId: issue.id,
    // `null` would deserialize to `None` on the Rust side and drop
    // the flag, leaving `bd update` with nothing to do (Collier-mnx).
    // The empty string is the explicit "clear" value.
    buildInput: value => ({ [cfg.inputKey]: value ?? '' }),
    applyToIssue: (cached, value) => ({ ...cached, [cfg.issueKey]: value }),
    errorLogMessage: `${field} update failed`,
    errorFallback: k('saveFailed'),
  })

  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const current = issue[cfg.issueKey] ?? null

  const startEdit = () => {
    // ponytail: seed the textarea with the current value (or empty
    // string for the null case). Trimmed-empty submissions collapse
    // back to null in handleSave.
    setDraft(current ?? '')
    setEditing(true)
  }

  const handleCancel = () => {
    setEditing(false)
    setDraft('')
  }

  const handleSave = () => {
    const next = normaliseDescription(draft)
    if (next === normaliseDescription(current)) {
      // No-op: user opened the editor and didn't change anything.
      // Skip the bd round-trip and just close.
      setEditing(false)
      setDraft('')
      return
    }
    mutation.mutate(next, {
      onSuccess: () => {
        setEditing(false)
        setDraft('')
        toast.success(k('saved'))
      },
    })
  }

  const heading = showHeading ? (
    <h3 data-testid={`${field}-heading`} style={headingStyle}>
      {k('title')}
    </h3>
  ) : null

  if (editing) {
    return (
      <div data-testid={`inline-${field}-edit-form`} style={formStyle}>
        {heading}
        <textarea
          data-testid={`inline-${field}-textarea`}
          value={draft}
          onChange={e => setDraft(e.target.value)}
          rows={6}
          autoFocus
          disabled={mutation.isPending}
          style={textareaStyle}
          aria-label={k('editAria')}
          placeholder={k('placeholder')}
        />
        {mutation.isError ? (
          <div
            data-testid={`inline-${field}-error`}
            role="alert"
            style={errorStyle}
          >
            {formatError(mutation.error)}
          </div>
        ) : null}
        <div style={actionsStyle}>
          <button
            type="button"
            data-testid={`inline-${field}-cancel`}
            onClick={handleCancel}
            disabled={mutation.isPending}
            style={primaryButtonStyle}
          >
            {t('beads.descriptionEdit.cancel')}
          </button>
          <button
            type="button"
            data-testid={`inline-${field}-save`}
            onClick={handleSave}
            disabled={mutation.isPending}
            style={
              mutation.isPending ? submitButtonDisabledStyle : submitButtonStyle
            }
          >
            {mutation.isPending
              ? t('beads.descriptionEdit.saving')
              : t('beads.descriptionEdit.save')}
          </button>
        </div>
      </div>
    )
  }

  const hasValue = normaliseDescription(current) !== null

  return (
    <div data-testid={`inline-${field}-display`} style={displayStyle}>
      {heading}
      {hasValue ? (
        <p data-testid={`${field}-text`} style={descriptionTextStyle}>
          {current}
        </p>
      ) : (
        <p data-testid={`${field}-empty-text`} style={emptyStyle}>
          {k('empty')}
        </p>
      )}
      <button
        type="button"
        data-testid={`inline-${field}-edit-button`}
        onClick={startEdit}
        style={editButtonStyle}
      >
        {hasValue ? k('edit') : k('add')}
      </button>
    </div>
  )
}

// ponytail: shared styles. All values are design tokens, no raw
// colours. The brand accent is intentionally absent — the Edit
// button is a primary action but the description edit is not
// destructive or P0-class (AC-14).

const headingStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  fontWeight: type.fontWeight.medium,
  color: palette.textMuted,
  textTransform: 'uppercase',
  margin: 0,
}

const displayStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[2],
  alignItems: 'flex-start',
}

const descriptionTextStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.sm,
  color: palette.textPrimary,
  whiteSpace: 'pre-wrap',
  margin: 0,
  padding: 0,
  width: '100%',
}

const emptyStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.sm,
  color: palette.textMuted,
  margin: 0,
  padding: 0,
  width: '100%',
}

const editButtonStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  fontWeight: type.fontWeight.medium,
  color: palette.textPrimary,
  backgroundColor: palette.surface,
  borderWidth: 1,
  borderStyle: 'solid',
  borderColor: palette.borderStrong,
  paddingInline: space[3],
  paddingBlock: space[1],
  cursor: 'pointer',
  alignSelf: 'flex-start',
}

const formStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[2],
}

const actionsStyle: CSSProperties = {
  display: 'flex',
  gap: space[2],
}

// Primary save button: textPrimary border reads as a highlight against the
// borderStrong of the cancel button next to it.
const submitButtonStyle: CSSProperties = {
  ...primaryButtonStyle,
  borderColor: palette.textPrimary,
}

const submitButtonDisabledStyle: CSSProperties = {
  ...primaryButtonStyle,
  color: palette.textMuted,
  borderColor: palette.border,
  cursor: 'not-allowed',
}

const errorStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  color: palette.textPrimary,
  backgroundColor: palette.surface,
  border: `1px solid ${palette.borderStrong}`,
  padding: space[2],
}
