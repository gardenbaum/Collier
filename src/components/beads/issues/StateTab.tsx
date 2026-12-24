/**
 * «State» tab of the issue detail (wave «Collier verbindet», package
 * 6): operational state such as `health: failing` or `mode: degraded`.
 * bd keeps one `dimension:value` label per dimension and records each
 * change as an event under the issue (`bd set-state`); the tab shows
 * the current values, sets a new one with an optional reason, and
 * lists the changes newest first.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { formatBdError } from '@/lib/error-format'
import { useIssueState, useSetState } from '@/hooks/useStates'

const fieldClass =
  'h-7 rounded-[var(--radius)] border border-[color:var(--border)] bg-transparent px-2 text-[12px]'
const ONE_WORD = /^[^\s=:]+$/

export function StateTab({ cwd, issueId }: { cwd: string; issueId: string }) {
  const { t, i18n } = useTranslation()
  const state = useIssueState(cwd, issueId)
  const setState = useSetState(cwd, issueId)
  const [dimension, setDimension] = useState('')
  const [value, setValue] = useState('')
  const [reason, setReason] = useState('')
  const valid = ONE_WORD.test(dimension.trim()) && ONE_WORD.test(value.trim())

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!valid) return
    setState.mutate(
      { dimension: dimension.trim(), value: value.trim(), reason },
      {
        onSuccess: () => {
          toast.success(t('beads.state.saved'))
          setValue('')
          setReason('')
        },
        onError: error => toast.error(formatBdError(error)),
      }
    )
  }

  if (state.isError) {
    return (
      <p role="alert" data-testid="state-error" className="p-2 text-[13px]">
        {formatBdError(state.error)}
      </p>
    )
  }
  const values = state.data?.values ?? []
  const history = state.data?.history ?? []

  return (
    <div data-testid="state-tab" className="flex flex-col gap-3 p-2">
      <p className="text-[12px] text-[color:var(--muted-foreground)]">
        {t('beads.state.hint')}
      </p>
      {state.data && values.length === 0 ? (
        <p data-testid="state-empty" className="text-[13px]">
          {t('beads.state.empty')}
        </p>
      ) : null}
      {values.length > 0 ? (
        <ul data-testid="state-values" className="flex flex-wrap gap-2">
          {values.map(v => (
            <li key={v.dimension}>
              <button
                type="button"
                data-testid="state-chip"
                title={t('beads.state.change')}
                className="rounded-full border border-[color:var(--border)] px-2 py-0.5 text-[12px] hover:bg-[color:var(--accent)]"
                onClick={() => {
                  setDimension(v.dimension)
                  setValue('')
                }}
              >
                <span className="text-[color:var(--muted-foreground)]">
                  {v.dimension}:
                </span>{' '}
                <span className="font-medium">{v.value}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <form
        data-testid="state-form"
        className="flex flex-wrap items-center gap-2"
        onSubmit={submit}
      >
        <input
          data-testid="state-dimension"
          className={`${fieldClass} w-28`}
          placeholder={t('beads.state.dimension')}
          aria-label={t('beads.state.dimension')}
          value={dimension}
          onChange={e => setDimension(e.target.value)}
        />
        <span aria-hidden>=</span>
        <input
          data-testid="state-value"
          className={`${fieldClass} w-28`}
          placeholder={t('beads.state.value')}
          aria-label={t('beads.state.value')}
          value={value}
          onChange={e => setValue(e.target.value)}
        />
        <input
          data-testid="state-reason"
          className={`${fieldClass} min-w-40 flex-1`}
          placeholder={t('beads.state.reason')}
          aria-label={t('beads.state.reason')}
          value={reason}
          onChange={e => setReason(e.target.value)}
        />
        <Button
          size="sm"
          type="submit"
          data-testid="state-set"
          disabled={!valid || setState.isPending}
        >
          {t('beads.state.set')}
        </Button>
      </form>

      {history.length > 0 ? (
        <section className="flex flex-col gap-1">
          <h3 className="text-[12px] font-semibold">
            {t('beads.state.history')}
          </h3>
          <ul data-testid="state-history" className="flex flex-col gap-1">
            {history.map(change => (
              <li
                key={change.id}
                data-testid="state-change"
                className="flex flex-wrap items-baseline gap-2 border-l-2 border-[color:var(--border)] ps-2 text-[12px]"
              >
                <span className="font-mono text-[11px] text-[color:var(--muted-foreground)]">
                  {new Date(change.at).toLocaleString(i18n.language)}
                </span>
                <span>{change.summary}</span>
                {change.reason ? (
                  <span className="text-[color:var(--muted-foreground)]">
                    «{change.reason}»
                  </span>
                ) : null}
                {change.actor ? (
                  <span className="font-mono text-[11px] text-[color:var(--muted-foreground)]">
                    {change.actor}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  )
}
