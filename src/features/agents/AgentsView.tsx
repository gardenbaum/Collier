/**
 * AgentsView — who works on what (wave «Mensch und Agenten im Blick»,
 * package 2). One card per assignee with their work in progress, the
 * time of the last change, orphaned claims and the ready work already
 * assigned to them; below, the ready work nobody holds yet, grouped
 * by epic, which can be started in parallel. Rules: `src/lib/agents.ts`.
 *
 * Agents, their work, the parallel groups and their issues form one
 * virtualized sequence of rows (Collier-Native-01, E03): an agent
 * with a thousand claims mounts only the rows on screen.
 */
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Bot, CircleAlert, HeartPulse, Layers } from 'lucide-react'
import {
  EmptyState,
  PriorityBadge,
  SectionLabel,
  VirtualRows,
} from '@/components/atoms'
import type { LeaseState } from '@/lib/bindings'
import type { IssueRow } from '@/lib/tauri-bindings'
import type { AgentSummary, AgentWork, ParallelGroup } from '@/lib/agents'
import { formatBdError } from '@/lib/error-format'
import { formatUntouched } from '@/lib/untouched-format'
import { useAgentOverview } from '@/hooks/useAgentOverview'
import { ReleaseClaim } from './ReleaseClaim'
import { MergeSlotCard } from './MergeSlotCard'
import { FormulaRunsCard } from './FormulaRunsCard'
import { AgentTimeline } from './AgentTimeline'
import { useBeadList } from '@/hooks/useBeadList'
import { ErrorNotice } from '@/components/atoms/ErrorNotice'
import { LoadingRows } from '@/components/atoms/LoadingRows'

export interface AgentsViewProps {
  cwd: string
  onOpenIssue: (id: string) => void
}

type Row =
  | { kind: 'label'; key: 'working' | 'parallel' }
  | { kind: 'empty' }
  | { kind: 'parallelEmpty' }
  | { kind: 'agent'; agent: AgentSummary }
  | { kind: 'work'; agent: AgentSummary; work: AgentWork }
  | { kind: 'nextLabel'; agent: AgentSummary }
  | { kind: 'next'; agent: AgentSummary; issue: IssueRow }
  | { kind: 'group'; group: ParallelGroup }
  | { kind: 'ready'; group: ParallelGroup; issue: IssueRow }

function toRows(
  agents: readonly AgentSummary[],
  parallel: readonly ParallelGroup[],
  idle: boolean
): Row[] {
  const rows: Row[] = [{ kind: 'label', key: 'working' }]
  if (idle && agents.length === 0) rows.push({ kind: 'empty' })
  for (const agent of agents) {
    rows.push({ kind: 'agent', agent })
    for (const work of agent.inProgress)
      rows.push({ kind: 'work', agent, work })
    if (agent.next.length > 0) {
      rows.push({ kind: 'nextLabel', agent })
      for (const issue of agent.next) rows.push({ kind: 'next', agent, issue })
    }
  }
  rows.push({ kind: 'label', key: 'parallel' })
  if (idle && parallel.length === 0) rows.push({ kind: 'parallelEmpty' })
  for (const group of parallel) {
    rows.push({ kind: 'group', group })
    for (const issue of group.issues) rows.push({ kind: 'ready', group, issue })
  }
  return rows
}

const agentKey = (agent: AgentSummary) => agent.assignee || 'unassigned'

function rowKey(row: Row): string {
  switch (row.kind) {
    case 'label':
      return `label:${row.key}`
    case 'empty':
    case 'parallelEmpty':
      return row.kind
    case 'agent':
      return `agent:${agentKey(row.agent)}`
    case 'work':
      return `work:${agentKey(row.agent)}:${row.work.issue.id}`
    case 'nextLabel':
      return `next:${agentKey(row.agent)}`
    case 'next':
      return `next:${agentKey(row.agent)}:${row.issue.id}`
    case 'group':
      return `group:${row.group.epic}`
    case 'ready':
      return `ready:${row.group.epic}:${row.issue.id}`
  }
}

function estimate(row: Row): number {
  if (row.kind === 'agent') return 52
  if (row.kind === 'empty') return 140
  if (row.kind === 'label') return 40
  return 30
}

export function AgentsView({ cwd, onOpenIssue }: AgentsViewProps) {
  const { t } = useTranslation()
  const { agents, parallel, isLoading, error, now, orphanHours } =
    useAgentOverview(cwd)
  const list = useBeadList(cwd)
  const idle = !isLoading && error == null
  const rows = toRows(agents, parallel, idle)

  const renderRow = (row: Row) => {
    switch (row.kind) {
      case 'label':
        return row.key === 'working' ? (
          <SectionLabel>{t('beads.views.agents.working')}</SectionLabel>
        ) : (
          <div
            data-testid="agents-parallel"
            className="flex flex-col gap-1 pt-4"
          >
            <SectionLabel>{t('beads.views.agents.parallel')}</SectionLabel>
            <p className="text-xs text-[color:var(--muted-foreground)]">
              {t('beads.views.agents.parallelHint')}
            </p>
          </div>
        )
      case 'empty':
        return (
          <EmptyState
            data-testid="agents-empty"
            icon={Bot}
            title={t('beads.views.agents.empty.title')}
            body={t('beads.views.agents.empty.body')}
          />
        )
      case 'parallelEmpty':
        return (
          <p
            data-testid="agents-parallel-empty"
            className="text-xs text-[color:var(--muted-foreground)]"
          >
            {t('beads.views.agents.parallelEmpty')}
          </p>
        )
      case 'agent':
        return <AgentHeader agent={row.agent} now={now} />
      case 'work':
        return (
          <div className="flex items-center gap-2">
            <IssueLine
              testid={`agent-work-${row.work.issue.id}`}
              agent={agentKey(row.agent)}
              issue={row.work.issue}
              lease={row.work.lease}
              warning={workWarning(t, row.work)}
              onOpen={onOpenIssue}
            />
            {row.work.orphaned ? (
              <ReleaseClaim
                cwd={cwd}
                id={row.work.issue.id}
                assignee={row.agent.assignee}
                lease={row.work.lease}
              />
            ) : null}
          </div>
        )
      case 'nextLabel':
        return (
          <span className="block px-2 pt-1 text-2xs text-[color:var(--muted-foreground)]">
            {t('beads.views.agents.next')}
          </span>
        )
      case 'next':
        return (
          <IssueLine
            testid={`agent-next-${row.issue.id}`}
            agent={agentKey(row.agent)}
            issue={row.issue}
            onOpen={onOpenIssue}
          />
        )
      case 'group':
        return <ParallelGroupHeader group={row.group} />
      case 'ready':
        return (
          <IssueLine
            testid={`agents-parallel-${row.issue.id}`}
            group={row.group.epic || 'none'}
            issue={row.issue}
            onOpen={onOpenIssue}
          />
        )
    }
  }

  return (
    <section
      data-testid="agents-view"
      aria-busy={isLoading}
      className="flex min-h-0 flex-1 flex-col gap-4 p-4"
    >
      {orphanHours !== undefined ? (
        <p className="text-xs text-[color:var(--muted-foreground)]">
          {t('beads.views.agents.hint', { hours: orphanHours })}
        </p>
      ) : null}

      <MergeSlotCard cwd={cwd} />
      <FormulaRunsCard cwd={cwd} onOpenIssue={onOpenIssue} />
      <AgentTimeline
        cwd={cwd}
        rows={list.data ?? []}
        onOpenIssue={onOpenIssue}
      />

      {isLoading ? <LoadingRows data-testid="agents-loading" /> : null}

      {error != null ? (
        <ErrorNotice data-testid="agents-error">
          {t('beads.views.agents.loadFailed', { error: formatBdError(error) })}
        </ErrorNotice>
      ) : null}

      <VirtualRows
        testid="agents-list"
        rows={rows}
        rowKey={rowKey}
        estimate={estimate}
        gap={2}
        renderRow={renderRow}
      />
    </section>
  )
}

function workWarning(t: TFunction, work: AgentWork): string | undefined {
  if (!work.orphaned) return undefined
  if (work.lease === 'expired') return t('beads.views.agents.leaseExpired')
  return formatUntouched(t, work.hours)
}

interface AgentHeaderProps {
  agent: AgentSummary
  now: number
}

function AgentHeader({ agent, now }: AgentHeaderProps) {
  const { t, i18n } = useTranslation()
  const name =
    agent.assignee === '' ? t('beads.views.agents.unassigned') : agent.assignee
  return (
    <header
      data-testid={`agent-card-${agentKey(agent)}`}
      data-orphaned={agent.orphanedCount}
      className="mt-2 flex flex-col gap-0.5 border-t border-[color:var(--border)] px-2 pt-2"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="min-w-0 truncate text-ui font-semibold">{name}</h3>
        <span className="shrink-0 text-2xs text-[color:var(--muted-foreground)]">
          {lastChangeLabel(t, i18n.language, agent.lastChange, now)}
        </span>
      </div>
      <p className="text-2xs text-[color:var(--muted-foreground)]">
        {t('beads.views.agents.inProgress', {
          count: agent.inProgress.length,
        })}
        {agent.orphanedCount > 0
          ? ` · ${t('beads.views.agents.orphaned', { count: agent.orphanedCount })}`
          : ''}
      </p>
    </header>
  )
}

function lastChangeLabel(
  t: TFunction,
  language: string,
  at: number | null,
  now: number
): string {
  if (at === null) return ''
  const time = new Date(at)
  const sameDay = new Date(now).toDateString() === time.toDateString()
  return t('beads.views.agents.lastChange', {
    time: sameDay
      ? time.toLocaleTimeString(language, {
          hour: '2-digit',
          minute: '2-digit',
        })
      : time.toLocaleDateString(language),
  })
}

function ParallelGroupHeader({ group }: { group: ParallelGroup }) {
  const { t } = useTranslation()
  const heading =
    group.epic === ''
      ? t('beads.views.agents.noEpic')
      : `${group.epic}${group.title ? ` · ${group.title}` : ''}`
  return (
    <div
      data-testid={`agents-parallel-group-${group.epic || 'none'}`}
      className="flex items-center gap-2 pt-2 text-xs font-medium"
    >
      <Layers
        aria-hidden="true"
        className="size-3.5 text-[color:var(--muted-foreground)]"
      />
      <span className="min-w-0 truncate">{heading}</span>
      <span className="text-2xs text-[color:var(--muted-foreground)]">
        {group.issues.length}
      </span>
    </div>
  )
}

interface IssueLineProps {
  testid: string
  /** The agent (assignee or "unassigned") the line belongs to. */
  agent?: string
  /** The parallel group (epic id or "none") the line belongs to. */
  group?: string
  issue: IssueRow
  /** bd 1.4 claim lease, for work in progress. */
  lease?: LeaseState
  /** Shown in red after the title (orphaned claims). */
  warning?: string
  onOpen: (id: string) => void
}

function IssueLine({
  testid,
  agent,
  group,
  issue,
  lease,
  warning,
  onOpen,
}: IssueLineProps) {
  const { t } = useTranslation()
  return (
    <button
      type="button"
      data-testid={testid}
      data-agent={agent}
      data-group={group}
      data-lease={lease}
      onClick={() => onOpen(issue.id)}
      className="flex w-full min-w-0 items-center gap-2 rounded-[var(--radius)] px-2 py-1 text-left hover:bg-[color:var(--sidebar-accent)]"
    >
      <PriorityBadge priority={issue.priority} />
      <span className="shrink-0 font-mono text-2xs text-[color:var(--muted-foreground)]">
        {issue.id}
      </span>
      <span className="min-w-0 flex-1 truncate text-ui">{issue.title}</span>
      {lease === 'live' ? (
        <span
          title={t('beads.views.agents.leaseLiveHint')}
          className="flex shrink-0 items-center gap-1 text-2xs text-[color:var(--muted-foreground)]"
        >
          <HeartPulse aria-hidden="true" className="size-3" />
          {t('beads.views.agents.leaseLive')}
        </span>
      ) : null}
      {warning !== undefined ? (
        <span className="flex shrink-0 items-center gap-1 text-2xs text-[color:var(--danger)]">
          <CircleAlert aria-hidden="true" className="size-3" />
          {warning}
        </span>
      ) : null}
    </button>
  )
}
