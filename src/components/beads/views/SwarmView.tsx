/**
 * SwarmView — read-only view of swarm molecules.
 *
 * Lists every swarm from `bd swarm list` (epic, coordinator, progress)
 * and shows the computed status of the selected one from
 * `bd swarm status <id>`: the epic's children grouped into completed,
 * active, ready and blocked, as bd derives them from the dependency
 * DAG. Rows open the issue detail. Creating swarms stays in the CLI.
 */
import { useState } from 'react'
import { useIsFetching, useQuery, useQueryClient } from '@tanstack/react-query'
import { Trans, useTranslation } from 'react-i18next'
import { RefreshCw, Users } from 'lucide-react'
import { commands } from '@/lib/tauri-bindings'
import type { SwarmIssue, SwarmSummary } from '@/lib/bindings'
import { formatError } from '@/lib/error-format'
import { cn } from '@/lib/utils'
import { EmptyState } from '@/components/atoms'
import { Button } from '@/components/ui/button'

export interface SwarmViewProps {
  /** Repository root passed to `bd swarm`. */
  cwd: string
  /** Called when an issue row is activated. */
  onOpenIssue: (id: string) => void
}

const GROUPS = ['active', 'ready', 'blocked', 'completed'] as const
type Group = (typeof GROUPS)[number]

const GROUP_TITLE_KEYS: Record<Group, string> = {
  active: 'beads.views.swarm.group.active',
  ready: 'beads.views.swarm.group.ready',
  blocked: 'beads.views.swarm.group.blocked',
  completed: 'beads.views.swarm.group.completed',
}

/** Placeholder rows while bd runs (same pattern as GatesView). */
function SkeletonRows({ testId }: { testId: string }) {
  return (
    <div data-testid={testId} className="flex min-h-0 flex-1 flex-col">
      {[0, 1, 2].map(i => (
        <div
          key={i}
          data-testid="swarm-skeleton"
          className="m-2 h-9 rounded-[var(--radius)] bg-[color:var(--surface-high)]"
        />
      ))}
    </div>
  )
}

function ProgressBar({ percent, label }: { percent: number; label: string }) {
  const value = Math.round(percent)
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
      className="h-1.5 w-full overflow-hidden rounded-full bg-[color:var(--surface-high)]"
    >
      <div
        className="h-full rounded-full bg-[color:var(--primary)]"
        style={{ inlineSize: `${value}%` }}
      />
    </div>
  )
}

function SwarmCard({
  swarm,
  selected,
  onSelect,
}: {
  swarm: SwarmSummary
  selected: boolean
  onSelect: () => void
}) {
  const { t } = useTranslation()
  const progress = t('beads.views.swarm.progress', {
    completed: swarm.completedIssues,
    total: swarm.totalIssues,
  })
  return (
    <button
      type="button"
      data-testid="swarm-card"
      data-swarm-id={swarm.id}
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        'flex w-full flex-col gap-1.5 border-b border-[color:var(--border)] px-4 py-3 text-start',
        selected
          ? 'bg-[color:var(--secondary)]'
          : 'hover:bg-[color:var(--secondary)]/50'
      )}
    >
      <span
        dir="auto"
        className="truncate text-sm font-medium text-[color:var(--foreground)] [text-align:match-parent]"
      >
        {swarm.epicTitle || swarm.title}
      </span>
      <span className="truncate font-mono text-xs text-[color:var(--muted-foreground)]">
        {swarm.id} · {swarm.epicId}
      </span>
      <ProgressBar
        percent={
          swarm.totalIssues > 0
            ? (swarm.completedIssues / swarm.totalIssues) * 100
            : 0
        }
        label={progress}
      />
      <span className="flex justify-between gap-2 text-xs text-[color:var(--muted-foreground)]">
        <span>{progress}</span>
        <span>
          {t('beads.views.swarm.activeCount', { count: swarm.activeIssues })}
        </span>
      </span>
      {swarm.coordinator ? (
        <span className="truncate text-xs text-[color:var(--muted-foreground)]">
          {t('beads.views.swarm.coordinator', {
            coordinator: swarm.coordinator,
          })}
        </span>
      ) : null}
    </button>
  )
}

function IssueRow({
  issue,
  group,
  onOpenIssue,
}: {
  issue: SwarmIssue
  group: Group
  onOpenIssue: (id: string) => void
}) {
  const { t } = useTranslation()
  let meta: string | null = null
  if (group === 'active' && issue.assignee) meta = issue.assignee
  if (group === 'completed' && issue.closedAt) meta = issue.closedAt
  if (group === 'blocked' && issue.blockedBy.length > 0)
    meta = t('beads.views.swarm.blockedBy', {
      ids: issue.blockedBy.join(', '),
    })
  return (
    <li>
      <button
        type="button"
        data-testid="swarm-issue"
        data-issue-id={issue.id}
        onClick={() => onOpenIssue(issue.id)}
        className="flex w-full flex-col gap-0.5 rounded-[var(--radius)] px-2 py-1.5 text-start hover:bg-[color:var(--secondary)]"
      >
        <span dir="auto" className="text-sm text-[color:var(--foreground)]">
          {issue.title}
        </span>
        <span className="font-mono text-xs text-[color:var(--muted-foreground)]">
          {issue.id}
          {meta ? ` · ${meta}` : ''}
        </span>
      </button>
    </li>
  )
}

function SwarmStatusPanel({
  cwd,
  swarm,
  onOpenIssue,
}: {
  cwd: string
  swarm: SwarmSummary
  onOpenIssue: (id: string) => void
}) {
  const { t } = useTranslation()
  const { data, isLoading, error } = useQuery({
    queryKey: ['beads', 'swarms', cwd, 'status', swarm.id],
    queryFn: async () => {
      const result = await commands.bdSwarmStatus(cwd, swarm.id)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })

  if (isLoading) {
    return <SkeletonRows testId="swarm-status-loading" />
  }
  if (error || !data) {
    return (
      <div
        data-testid="swarm-status-error"
        role="alert"
        className="flex flex-col gap-1 p-4 text-sm"
      >
        <span className="font-medium text-[color:var(--danger)]">
          {t('beads.views.swarm.statusError')}
        </span>
        <span className="font-mono text-xs text-[color:var(--muted-foreground)]">
          {formatError(error)}
        </span>
      </div>
    )
  }

  return (
    <div
      data-testid="swarm-status"
      className="grid min-h-0 flex-1 auto-rows-min grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-4 overflow-y-auto p-4"
    >
      {GROUPS.map(group => {
        const issues = data[group]
        return (
          <section
            key={group}
            data-testid={`swarm-group-${group}`}
            aria-label={t(GROUP_TITLE_KEYS[group])}
            className="flex flex-col gap-1"
          >
            <h3 className="flex items-center justify-between px-2 text-xs font-medium tracking-wide text-[color:var(--muted-foreground)] uppercase">
              <span>{t(GROUP_TITLE_KEYS[group])}</span>
              <span>{issues.length}</span>
            </h3>
            {issues.length === 0 ? (
              <p className="px-2 text-xs text-[color:var(--muted-foreground)]">
                {t('beads.views.swarm.groupEmpty')}
              </p>
            ) : (
              <ul className="flex flex-col">
                {issues.map(issue => (
                  <IssueRow
                    key={issue.id}
                    issue={issue}
                    group={group}
                    onOpenIssue={onOpenIssue}
                  />
                ))}
              </ul>
            )}
          </section>
        )
      })}
    </div>
  )
}

export function SwarmView({ cwd, onOpenIssue }: SwarmViewProps) {
  const { t } = useTranslation()
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const queryClient = useQueryClient()
  // The status queries nest under the list key, so Refresh re-reads the
  // list and the selected swarm's status together.
  const swarmsKey = ['beads', 'swarms', cwd]
  const isFetching = useIsFetching({ queryKey: swarmsKey }) > 0
  const { data, isLoading, error } = useQuery({
    queryKey: swarmsKey,
    queryFn: async () => {
      const result = await commands.bdSwarmList(cwd)
      if (result.status === 'ok') return result.data
      throw result.error
    },
  })

  const swarms = data ?? []
  const selected = swarms.find(s => s.id === selectedId) ?? swarms[0]

  return (
    <section
      data-testid="swarm-view"
      aria-label={t('beads.views.swarm.title')}
      aria-busy={isLoading ? 'true' : undefined}
      className="flex h-full min-h-0 flex-col bg-[color:var(--background)] text-[color:var(--foreground)]"
    >
      <div className="flex items-center justify-between border-b border-[color:var(--border)] px-4 py-2 text-xs text-[color:var(--muted-foreground)]">
        <span data-testid="swarm-count">
          {data ? t('beads.views.swarm.count', { count: swarms.length }) : null}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="swarm-refresh"
          disabled={isFetching}
          onClick={() =>
            void queryClient.invalidateQueries({ queryKey: swarmsKey })
          }
        >
          <RefreshCw aria-hidden="true" />
          {t('beads.views.swarm.refresh')}
        </Button>
      </div>
      {isLoading ? (
        <SkeletonRows testId="swarm-loading" />
      ) : error ? (
        <div
          data-testid="swarm-error"
          role="alert"
          className="flex flex-col gap-1 p-4 text-sm"
        >
          <span className="font-medium text-[color:var(--danger)]">
            {t('beads.views.swarm.error')}
          </span>
          <span className="font-mono text-xs text-[color:var(--muted-foreground)]">
            {formatError(error)}
          </span>
        </div>
      ) : !selected ? (
        <div
          data-testid="swarm-empty"
          className="flex flex-1 items-center justify-center"
        >
          <EmptyState
            icon={Users}
            title={t('beads.views.swarm.empty.title')}
            body={
              <Trans
                i18nKey="beads.views.swarm.empty.body"
                components={{ code: <code dir="ltr" className="font-mono" /> }}
              />
            }
          />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <div
            data-testid="swarm-list"
            className="flex w-72 shrink-0 flex-col overflow-y-auto border-e border-[color:var(--border)]"
          >
            {swarms.map(swarm => (
              <SwarmCard
                key={swarm.id}
                swarm={swarm}
                selected={swarm.id === selected.id}
                onSelect={() => setSelectedId(swarm.id)}
              />
            ))}
          </div>
          <SwarmStatusPanel
            key={selected.id}
            cwd={cwd}
            swarm={selected}
            onOpenIssue={onOpenIssue}
          />
        </div>
      )}
    </section>
  )
}
