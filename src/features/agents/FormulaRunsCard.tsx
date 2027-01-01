/**
 * FormulaRunsCard — the open formula runs (molecules from `bd mol
 * pour`, Wave C package 4): how many steps are done, which step an
 * agent works on, an estimate from the closing rate, and the steps
 * with their state. A run whose steps are all done but whose root is
 * still open (`bd mol stale`) offers to close the root.
 * Hidden while the workspace has no open run.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, Workflow } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import type { MolRun } from '@/lib/bindings'
import { commands } from '@/lib/tauri-bindings'
import { formatBdError } from '@/lib/error-format'
import { cn } from '@/lib/utils'

const runsKey = (cwd: string) => ['beads', 'mol-runs', cwd] as const

/** Minutes left at the closing rate so far; `null` without two closes. */
function minutesLeft(run: MolRun): number | null {
  if (run.completed < 2 || !run.firstClosed || !run.lastClosed) return null
  const spanMs = Date.parse(run.lastClosed) - Date.parse(run.firstClosed)
  if (!(spanMs > 0)) return null
  const perStepMs = spanMs / (run.completed - 1)
  return Math.max(
    1,
    Math.round(((run.total - run.completed) * perStepMs) / 60_000)
  )
}

const STATE_CLASS: Record<string, string> = {
  done: 'text-[color:var(--muted-foreground)] line-through',
  current: 'font-medium',
  ready: '',
  blocked: 'text-[color:var(--muted-foreground)]',
  pending: 'text-[color:var(--muted-foreground)]',
}

function Steps({
  cwd,
  id,
  onOpenIssue,
}: {
  cwd: string
  id: string
  onOpenIssue: (id: string) => void
}) {
  const { t } = useTranslation()
  const steps = useQuery({
    queryKey: ['beads', 'mol-steps', cwd, id],
    queryFn: async () => {
      const result = await commands.bdMolSteps(cwd, id)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
  if (steps.error) {
    return (
      <p role="alert" className="text-[12px] text-[color:var(--danger)]">
        {formatBdError(steps.error)}
      </p>
    )
  }
  return (
    <ol
      data-testid={`formula-run-steps-${id}`}
      className="flex flex-col gap-0.5"
    >
      {(steps.data ?? []).map(step => (
        <li key={step.id}>
          <button
            type="button"
            data-testid={`formula-step-${step.id}`}
            data-state={step.state}
            onClick={() => onOpenIssue(step.id)}
            className="flex w-full min-w-0 items-center gap-2 rounded-[var(--radius)] px-2 py-1 text-left text-[12px] hover:bg-[color:var(--sidebar-accent)]"
          >
            <span className="w-20 shrink-0 text-[11px] text-[color:var(--muted-foreground)]">
              {t(`beads.views.agents.runs.state.${step.state}`, {
                defaultValue: step.state,
              })}
            </span>
            <span
              className={cn('min-w-0 flex-1 truncate', STATE_CLASS[step.state])}
            >
              {step.title}
            </span>
            {step.assignee ? (
              <span className="shrink-0 text-[11px] font-medium">
                {step.assignee}
              </span>
            ) : null}
          </button>
        </li>
      ))}
    </ol>
  )
}

function RunRow({
  cwd,
  run,
  onOpenIssue,
}: {
  cwd: string
  run: MolRun
  onOpenIssue: (id: string) => void
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [open, setOpen] = useState(false)
  const close = useMutation({
    mutationFn: async () => {
      const result = await commands.bdClose(cwd, run.id, null)
      if (result.status === 'ok') return result.data
      throw result.error
    },
    onSuccess: () =>
      void queryClient.invalidateQueries({ queryKey: ['beads'] }),
    onError: error => toast.error(formatBdError(error)),
  })
  const percent =
    run.total > 0 ? Math.round((run.completed / run.total) * 100) : 0
  const left = minutesLeft(run)
  const Chevron = open ? ChevronDown : ChevronRight

  return (
    <li
      data-testid={`formula-run-${run.id}`}
      data-stale={run.stale}
      className="flex flex-col gap-1.5"
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-expanded={open}
          data-testid={`formula-run-toggle-${run.id}`}
          onClick={() => setOpen(o => !o)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
        >
          <Chevron className="size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 truncate text-[13px] font-medium">
            {run.title}
          </span>
          <span className="shrink-0 font-mono text-[11px] text-[color:var(--muted-foreground)]">
            {run.id}
          </span>
        </button>
        <span
          data-testid={`formula-run-count-${run.id}`}
          className="shrink-0 text-[12px] tabular-nums"
        >
          {t('beads.views.agents.runs.count', {
            done: run.completed,
            total: run.total,
          })}
        </span>
        {run.stale ? (
          <Button
            size="sm"
            variant="outline"
            data-testid={`formula-run-close-${run.id}`}
            disabled={close.isPending}
            title={t('beads.views.agents.runs.closeHint')}
            onClick={() => close.mutate()}
          >
            {t('beads.views.agents.runs.close')}
          </Button>
        ) : null}
      </div>
      <div
        role="progressbar"
        aria-label={t('beads.views.agents.runs.progress', { title: run.title })}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        className="h-1.5 w-full overflow-hidden rounded-full bg-[color:var(--surface-high)]"
      >
        <div
          className="h-full rounded-full bg-[color:var(--primary)]"
          style={{ inlineSize: `${percent}%` }}
        />
      </div>
      <p className="text-[11px] text-[color:var(--muted-foreground)]">
        {run.stale
          ? t('beads.views.agents.runs.stale')
          : run.inProgress > 0
            ? t('beads.views.agents.runs.working', { count: run.inProgress })
            : t('beads.views.agents.runs.idle')}
        {left !== null && !run.stale
          ? ` · ${
              left < 90
                ? t('beads.views.agents.runs.etaMinutes', { count: left })
                : t('beads.views.agents.runs.etaHours', {
                    count: Math.round(left / 60),
                  })
            }`
          : null}
      </p>
      {open ? <Steps cwd={cwd} id={run.id} onOpenIssue={onOpenIssue} /> : null}
    </li>
  )
}

export function FormulaRunsCard({
  cwd,
  onOpenIssue,
}: {
  cwd: string
  onOpenIssue: (id: string) => void
}) {
  const { t } = useTranslation()
  const runs = useQuery({
    queryKey: runsKey(cwd),
    queryFn: async () => {
      const result = await commands.bdMolRuns(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })
  if (runs.error) {
    return (
      <p
        role="alert"
        data-testid="formula-runs-error"
        className="text-[12px] text-[color:var(--danger)]"
      >
        {t('beads.views.agents.runs.failed', {
          error: formatBdError(runs.error),
        })}
      </p>
    )
  }
  const data = runs.data
  if (!data || data.runs.length === 0) return null

  return (
    <section
      data-testid="formula-runs"
      aria-labelledby="formula-runs-title"
      className="flex flex-col gap-3 rounded-[var(--radius)] border border-[color:var(--border)] p-3"
    >
      <div className="flex items-center gap-2">
        <Workflow className="size-4 shrink-0" aria-hidden />
        <h3 id="formula-runs-title" className="text-[13px] font-semibold">
          {t('beads.views.agents.runs.title')}
        </h3>
        {data.truncated ? (
          <span className="text-[11px] text-[color:var(--muted-foreground)]">
            {t('beads.views.agents.runs.truncated', {
              count: data.runs.length,
            })}
          </span>
        ) : null}
      </div>
      <ul className="flex flex-col gap-3">
        {data.runs.map(run => (
          <RunRow key={run.id} cwd={cwd} run={run} onOpenIssue={onOpenIssue} />
        ))}
      </ul>
    </section>
  )
}
