/**
 * The description and comments tabs of the issue detail, and the
 * date format the detail uses.
 */
import { useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { formatDate } from './issue-date'
import type { Comment, Issue } from '@/lib/bindings'
import { palette, space, type } from '@/lib/design-tokens'
import { primaryButtonStyle, textareaStyle } from '@/lib/form-styles'
import { formatBdError, formatError } from '@/lib/error-format'
import { ScheduleFields } from './ScheduleFields'
import {
  InlineDescriptionEdit,
  InlineTextFieldEdit,
} from './InlineDescriptionEdit'
import { IssueLintHint } from './IssueLintHint'

export function DescriptionTab({
  cwd,
  issue,
  showQuery,
}: {
  /** Repository root — forwarded to InlineDescriptionEdit so the
   *  underlying `commands.bdUpdate` writes back into the right
   *  Beads workspace. */
  cwd: string
  issue: Issue | undefined
  showQuery: { isLoading: boolean; isError: boolean; error: unknown }
}) {
  const { t } = useTranslation()
  if (showQuery.isLoading) {
    return (
      <div data-testid="description-loading" style={messageStyle}>
        {t('beads.issueDetail.loading')}
      </div>
    )
  }
  if (showQuery.isError) {
    return (
      <div data-testid="description-error" style={messageStyle} role="alert">
        {formatBdError(showQuery.error)}
      </div>
    )
  }
  if (!issue) {
    return (
      <div data-testid="description-empty" style={messageStyle}>
        {t('beads.issueDetail.noData')}
      </div>
    )
  }
  // ponytail: render the editable description field via
  // InlineDescriptionEdit (R4). The wrapper `description-body`
  // testid still wraps everything so existing selectors keep
  // matching.
  return (
    <div data-testid="description-body" style={descriptionBodyStyle}>
      <IssueLintHint cwd={cwd} issue={issue} />
      <InlineDescriptionEdit cwd={cwd} issue={issue} />
      <InlineTextFieldEdit
        cwd={cwd}
        issue={issue}
        field="acceptance"
        showHeading
      />
      <InlineTextFieldEdit cwd={cwd} issue={issue} field="design" showHeading />
      <InlineTextFieldEdit cwd={cwd} issue={issue} field="notes" showHeading />
      <ScheduleFields cwd={cwd} issue={issue} />
    </div>
  )
}

export function CommentsTab({
  query,
  mutation,
}: {
  query: {
    data: Comment[] | undefined
    isLoading: boolean
    isError: boolean
    error: unknown
  }
  mutation: {
    mutate: (body: string) => void
    isPending: boolean
    isError: boolean
    error: unknown
  }
}) {
  const { t } = useTranslation()
  const [draft, setDraft] = useState('')

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = draft.trim()
    if (trimmed.length === 0 || mutation.isPending) return
    mutation.mutate(trimmed)
    setDraft('')
  }

  if (query.isLoading) {
    return (
      <div data-testid="comments-loading" style={messageStyle}>
        {t('beads.issueDetail.loading')}
      </div>
    )
  }
  if (query.isError) {
    return (
      <div data-testid="comments-error" style={messageStyle} role="alert">
        {formatBdError(query.error)}
      </div>
    )
  }

  // ponytail: M6 R8 — sort comments by `created_at` ascending so
  // the thread reads chronologically (oldest at the top, newest at
  // the bottom, like a chat transcript). `bd comments <id> --json`
  // doesn't promise a particular order on the wire, and Dolt /
  // JSONL reads can return insertion-order or a different order
  // depending on the index used. Sorting here makes the UI
  // deterministic regardless of the upstream ordering and matches
  // the "Thread/order by time" requirement. ISO 8601 strings sort
  // lexicographically the same way they sort chronologically, so a
  // `String#localeCompare` is enough — no `new Date()` parse needed.
  const comments = [...(query.data ?? [])].sort((a, b) =>
    a.created_at.localeCompare(b.created_at)
  )

  return (
    <div data-testid="comments-tab" style={commentsTabStyle}>
      <ul style={commentsListStyle}>
        {comments.length === 0 ? (
          <li
            data-testid="comments-empty"
            style={{ ...messageStyle, listStyle: 'none' }}
          >
            {t('beads.issueDetail.comments.empty')}
          </li>
        ) : (
          comments.map(c => (
            <li
              key={c.id}
              data-testid="comment-row"
              data-comment-id={c.id}
              style={commentRowStyle}
            >
              <header style={commentHeaderStyle}>
                <span style={commentAuthorStyle}>{c.author}</span>
                <span style={commentDateStyle}>{formatDate(c.created_at)}</span>
              </header>
              <p style={commentBodyStyle}>{c.body}</p>
            </li>
          ))
        )}
      </ul>

      {mutation.isError ? (
        <div
          data-testid="comment-mutation-error"
          style={mutationErrorStyle}
          role="alert"
        >
          {formatError(
            mutation.error,
            t('beads.issueDetail.comments.postFailed')
          )}
        </div>
      ) : null}

      <form onSubmit={handleSubmit} style={commentFormStyle}>
        <textarea
          data-testid="comment-input"
          value={draft}
          onChange={e => setDraft(e.target.value)}
          placeholder={t('beads.issueDetail.comments.placeholder')}
          disabled={mutation.isPending}
          style={textareaStyle}
          rows={3}
          aria-label={t('beads.issueActions.newComment')}
        />
        <button
          type="submit"
          data-testid="comment-submit-button"
          disabled={mutation.isPending || draft.trim().length === 0}
          style={
            mutation.isPending || draft.trim().length === 0
              ? submitButtonDisabledStyle
              : submitButtonStyle
          }
        >
          {mutation.isPending
            ? t('beads.issueActions.posting')
            : t('beads.issueActions.postComment')}
        </button>
      </form>
    </div>
  )
}

const messageStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.sm,
  color: palette.textMuted,
  padding: space[2],
}

const descriptionBodyStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[4],
}

// descriptionTextStyle used to live here; the actual styling for
// the description paragraph moved into InlineDescriptionEdit.tsx
// (R4 — the description became editable). Kept the dl layout below
// unchanged.

const commentsTabStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[3],
}

const commentsListStyle: CSSProperties = {
  listStyle: 'none',
  margin: 0,
  padding: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: space[2],
}

const commentRowStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[1],
  backgroundColor: palette.surface,
  border: `1px solid ${palette.border}`,
  padding: space[3],
}

const commentHeaderStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'baseline',
  gap: space[2],
}

const commentAuthorStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.sm,
  fontWeight: type.fontWeight.medium,
  color: palette.textPrimary,
}

const commentDateStyle: CSSProperties = {
  fontFamily: 'ui-monospace, SFMono-Regular, monospace',
  fontSize: type.fontSize.xs,
  color: palette.textMuted,
  marginInlineStart: 'auto',
}

const commentBodyStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.sm,
  color: palette.textPrimary,
  whiteSpace: 'pre-wrap',
  margin: 0,
}

const commentFormStyle: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  gap: space[2],
}

// Comment submit button: alignSelf flex-start so the button doesn't
// stretch to the full form width — the textarea above already does.
const submitButtonStyle: CSSProperties = {
  ...primaryButtonStyle,
  alignSelf: 'flex-start',
}

const submitButtonDisabledStyle: CSSProperties = {
  ...primaryButtonStyle,
  alignSelf: 'flex-start',
  color: palette.textMuted,
  borderColor: palette.border,
  cursor: 'not-allowed',
}

const mutationErrorStyle: CSSProperties = {
  fontFamily: type.fontFamily.sans,
  fontSize: type.fontSize.xs,
  color: palette.textPrimary,
  backgroundColor: palette.surface,
  border: `1px solid ${palette.borderStrong}`,
  padding: space[2],
}
