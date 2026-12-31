/**
 * «Change ID» next to the issue ID in the detail (wave «Sicherheitsnetz
 * und Vorlagen», package 4). `bd rename` also rewrites references,
 * dependencies, labels and comments; the prefix stays, so the issue
 * remains in this database's namespace.
 */
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { formatBdError } from '@/lib/error-format'
import { inputStyle } from '@/lib/form-styles'
import { idPrefix, useRenameIssue } from '@/hooks/useIssueHygiene'

const smallButton =
  'shrink-0 rounded-[var(--radius)] border border-[color:var(--border)] px-2 py-0.5 text-[11px] font-sans hover:bg-[color:var(--sidebar-accent)] disabled:opacity-50'

export function IssueRenameId({
  cwd,
  issueId,
}: {
  cwd: string
  issueId: string
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState(issueId)
  const rename = useRenameIssue(cwd)
  const prefix = idPrefix(issueId)
  const next = value.trim()
  const valid =
    prefix !== '' &&
    next !== issueId &&
    next.startsWith(prefix) &&
    next.length > prefix.length &&
    /^[A-Za-z0-9_.-]+$/.test(next)

  if (prefix === '') return null
  if (!open) {
    return (
      <button
        type="button"
        data-testid="issue-rename-open"
        onClick={() => {
          setValue(issueId)
          setOpen(true)
        }}
        className={smallButton}
      >
        {t('beads.rename.open')}
      </button>
    )
  }

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!valid || rename.isPending) return
    rename.mutate(
      { id: issueId, newId: next },
      {
        onSuccess: newId => {
          setOpen(false)
          toast.success(t('beads.rename.done', { from: issueId, to: newId }))
        },
      }
    )
  }

  return (
    <form
      data-testid="issue-rename-form"
      onSubmit={submit}
      className="flex flex-wrap items-center gap-1"
    >
      <input
        type="text"
        data-testid="issue-rename-input"
        aria-label={t('beads.rename.aria')}
        value={value}
        onChange={e => setValue(e.target.value)}
        autoComplete="off"
        spellCheck={false}
        style={{ ...inputStyle, width: 180, padding: '2px 6px' }}
      />
      <button
        type="submit"
        data-testid="issue-rename-save"
        disabled={!valid || rename.isPending}
        className={smallButton}
      >
        {t('beads.rename.save')}
      </button>
      <button
        type="button"
        data-testid="issue-rename-cancel"
        onClick={() => {
          setOpen(false)
          rename.reset()
        }}
        className={smallButton}
      >
        {t('beads.common.cancel')}
      </button>
      <span className="basis-full font-sans text-[11px] text-[color:var(--muted-foreground)]">
        {t('beads.rename.hint', { prefix })}
      </span>
      {rename.error ? (
        <span
          role="alert"
          data-testid="issue-rename-error"
          className="basis-full font-sans text-[11px] text-[color:var(--danger)]"
        >
          {formatBdError(rename.error)}
        </span>
      ) : null}
    </form>
  )
}
