/**
 * «Duplikat von …» / «Ersetzt durch …» in the issue detail (wave
 * «Zeit und Aufräumen», package 3). Closes the shown issue with
 * `bd duplicate --of` or `bd supersede --with`; bd links it to the
 * other issue, so the Deps tab shows where it went.
 */
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { Issue } from '@/lib/bindings'
import { formatError } from '@/lib/error-format'
import {
  actionButtonStyle,
  buttonDisabledStyle,
  errorBoxStyle,
  inputStyle,
  selectStyle,
} from '@/lib/form-styles'
import {
  useCloseAsReplaced,
  type ReplaceKind,
} from '@/hooks/useCloseAsReplaced'

export function IssueReplaceForm({
  cwd,
  issue,
}: {
  cwd: string
  issue: Issue
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<ReplaceKind>('duplicate')
  const [other, setOther] = useState('')
  const mutation = useCloseAsReplaced()
  if (issue.status === 'closed') return null

  const target = other.trim()
  const valid = target !== '' && target !== issue.id
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!valid || mutation.isPending) return
    mutation.mutate(
      { cwd, id: issue.id, other: target, kind },
      {
        onSuccess: () => {
          setOpen(false)
          setOther('')
          toast.success(
            t(`beads.replace.done.${kind}`, { id: issue.id, other: target })
          )
        },
      }
    )
  }

  if (!open) {
    return (
      <button
        type="button"
        data-testid="issue-replace-open"
        onClick={() => {
          mutation.reset()
          setOpen(true)
        }}
        style={{ ...actionButtonStyle, alignSelf: 'flex-start' }}
      >
        {t('beads.replace.open')}
      </button>
    )
  }

  return (
    <form
      data-testid="issue-replace-form"
      onSubmit={submit}
      className="flex flex-col gap-2"
    >
      <div className="flex flex-wrap items-center gap-2">
        <select
          data-testid="issue-replace-kind"
          aria-label={t('beads.replace.kindAria')}
          value={kind}
          onChange={e => setKind(e.target.value as ReplaceKind)}
          disabled={mutation.isPending}
          style={{ ...selectStyle, width: 'auto' }}
        >
          <option value="duplicate">{t('beads.replace.kind.duplicate')}</option>
          <option value="supersede">{t('beads.replace.kind.supersede')}</option>
        </select>
        <input
          type="text"
          data-testid="issue-replace-other"
          aria-label={t('beads.replace.otherAria')}
          placeholder={t('beads.replace.otherPlaceholder')}
          value={other}
          onChange={e => setOther(e.target.value)}
          disabled={mutation.isPending}
          autoComplete="off"
          spellCheck={false}
          autoFocus
          style={{ ...inputStyle, width: 'auto', flex: 1, minWidth: 120 }}
        />
      </div>
      <p className="text-[12px] text-[color:var(--muted-foreground)]">
        {t('beads.replace.hint')}
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          data-testid="issue-replace-cancel"
          onClick={() => setOpen(false)}
          disabled={mutation.isPending}
          style={actionButtonStyle}
        >
          {t('beads.common.cancel')}
        </button>
        <button
          type="submit"
          data-testid="issue-replace-confirm"
          disabled={!valid || mutation.isPending}
          style={
            !valid || mutation.isPending
              ? buttonDisabledStyle
              : actionButtonStyle
          }
        >
          {t('beads.replace.confirm')}
        </button>
      </div>
      {mutation.error ? (
        <div
          data-testid="issue-replace-error"
          role="alert"
          style={errorBoxStyle}
        >
          {formatError(mutation.error, t('beads.replace.failed'))}
        </div>
      ) : null}
    </form>
  )
}
