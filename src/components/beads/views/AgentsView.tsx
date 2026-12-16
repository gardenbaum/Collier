/**
 * AgentsView — who works on what (wave «Mensch und Agenten im Blick»,
 * package 2). One card per assignee with their work in progress, the
 * time of the last change, orphaned claims and the ready work already
 * assigned to them; below, the ready work nobody holds yet, grouped
 * by epic, which can be started in parallel. Rules: `src/lib/agents.ts`.
 */
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Bot, CircleAlert, Layers } from 'lucide-react'
import { EmptyState, PriorityBadge, SectionLabel } from '@/components/atoms'
import type { Issue } from '@/lib/bindings'
import type { AgentSummary, ParallelGroup } from '@/lib/agents'
import { formatBdError } from '@/lib/error-format'
import { formatUntouched } from '@/lib/untouched-format'
import { useAgentOverview } from '@/hooks/useAgentOverview'

export interface AgentsViewProps {
  cwd: string
  onOpenIssue: (id: string) => void
}

export function AgentsView({ cwd, onOpenIssue }: AgentsViewProps) {
  const { t } = useTranslation()
  const { agents, parallel, isLoading, error, now, orphanHours } =
    useAgentOverview(cwd)
  const idle = !isLoading && error == null

  return (
    <section
      data-testid="agents-view"
      aria-busy={isLoading}
      className="flex flex-col gap-4 overflow-y-auto p-4"
    >
      <p className="text-[12px] text-[color:var(--muted-foreground)]">
        {t('beads.views.agents.hint', { hours: orphanHours })}
      </p>

      {error != null ? (
        <p
          role="alert"
          data-testid="agents-error"
          className="text-[12px] text-[color:var(--danger)]"
        >
          {t('beads.views.agents.loadFailed', { error: formatBdError(error) })}
        </p>
      ) : null}

      <div className="flex flex-col gap-2">
        <SectionLabel>{t('beads.views.agents.working')}</SectionLabel>
        {idle && agents.length === 0 ? (
          <EmptyState
            data-testid="agents-empty"
            icon={Bot}
            title={t('beads.views.agents.empty.title')}
            body={t('beads.views.agents.empty.body')}
          />
        ) : null}
        <ul role="list" className="grid gap-2 md:grid-cols-2">
          {agents.map(agent => (
            <li key={agent.assignee}>
              <AgentCard agent={agent} now={now} onOpenIssue={onOpenIssue} />
            </li>
          ))}
        </ul>
      </div>

      <div className="flex flex-col gap-2" data-testid="agents-parallel">
        <SectionLabel>{t('beads.views.agents.parallel')}</SectionLabel>
        <p className="text-[12px] text-[color:var(--muted-foreground)]">
          {t('beads.views.agents.parallelHint')}
        </p>
        {idle && parallel.length === 0 ? (
          <p
            data-testid="agents-parallel-empty"
            className="text-[12px] text-[color:var(--muted-foreground)]"
          >
            {t('beads.views.agents.parallelEmpty')}
          </p>
        ) : null}
        {parallel.map(group => (
          <ParallelGroupBlock
            key={group.epic}
            group={group}
            onOpenIssue={onOpenIssue}
          />
        ))}
      </div>
    </section>
  )
}

interface AgentCardProps {
  agent: AgentSummary
  now: number
  onOpenIssue: (id: string) => void
}

function AgentCard({ agent, now, onOpenIssue }: AgentCardProps) {
  const { t, i18n } = useTranslation()
  const name =
    agent.assignee === '' ? t('beads.views.agents.unassigned') : agent.assignee
  return (
    <article
      data-testid={`agent-card-${agent.assignee || 'unassigned'}`}
      data-orphaned={agent.orphanedCount}
      className="flex h-full flex-col gap-2 rounded-[var(--radius)] border border-[color:var(--border)] p-3"
    >
      <header className="flex items-baseline justify-between gap-2">
        <h3 className="min-w-0 truncate text-[13px] font-semibold">{name}</h3>
        <span className="shrink-0 text-[11px] text-[color:var(--muted-foreground)]">
          {lastChangeLabel(t, i18n.language, agent.lastChange, now)}
        </span>
      </header>
      <p className="text-[11px] text-[color:var(--muted-foreground)]">
        {t('beads.views.agents.inProgress', {
          count: agent.inProgress.length,
        })}
        {agent.orphanedCount > 0
          ? ` · ${t('beads.views.agents.orphaned', { count: agent.orphanedCount })}`
          : ''}
      </p>
      {agent.inProgress.length > 0 ? (
        <ul role="list" className="flex flex-col gap-1">
          {agent.inProgress.map(work => (
            <li key={work.issue.id}>
              <IssueLine
                testid={`agent-work-${work.issue.id}`}
                issue={work.issue}
                warning={
                  work.orphaned && work.hours !== null
                    ? formatUntouched(t, work.hours)
                    : undefined
                }
                onOpen={onOpenIssue}
              />
            </li>
          ))}
        </ul>
      ) : null}
      {agent.next.length > 0 ? (
        <div className="flex flex-col gap-1">
          <span className="text-[11px] text-[color:var(--muted-foreground)]">
            {t('beads.views.agents.next')}
          </span>
          <ul role="list" className="flex flex-col gap-1">
            {agent.next.map(issue => (
              <li key={issue.id}>
                <IssueLine
                  testid={`agent-next-${issue.id}`}
                  issue={issue}
                  onOpen={onOpenIssue}
                />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </article>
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

interface ParallelGroupBlockProps {
  group: ParallelGroup
  onOpenIssue: (id: string) => void
}

function ParallelGroupBlock({ group, onOpenIssue }: ParallelGroupBlockProps) {
  const { t } = useTranslation()
  const heading =
    group.epic === ''
      ? t('beads.views.agents.noEpic')
      : `${group.epic}${group.title ? ` · ${group.title}` : ''}`
  return (
    <div
      data-testid={`agents-parallel-group-${group.epic || 'none'}`}
      className="flex flex-col gap-1"
    >
      <div className="flex items-center gap-2 text-[12px] font-medium">
        <Layers
          aria-hidden="true"
          className="size-3.5 text-[color:var(--muted-foreground)]"
        />
        <span className="min-w-0 truncate">{heading}</span>
        <span className="text-[11px] text-[color:var(--muted-foreground)]">
          {group.issues.length}
        </span>
      </div>
      <ul role="list" className="flex flex-col gap-1">
        {group.issues.map(issue => (
          <li key={issue.id}>
            <IssueLine
              testid={`agents-parallel-${issue.id}`}
              issue={issue}
              onOpen={onOpenIssue}
            />
          </li>
        ))}
      </ul>
    </div>
  )
}

interface IssueLineProps {
  testid: string
  issue: Issue
  /** Shown in red after the title (orphaned claims). */
  warning?: string
  onOpen: (id: string) => void
}

function IssueLine({ testid, issue, warning, onOpen }: IssueLineProps) {
  return (
    <button
      type="button"
      data-testid={testid}
      onClick={() => onOpen(issue.id)}
      className="flex w-full min-w-0 items-center gap-2 rounded-[var(--radius)] px-2 py-1 text-left hover:bg-[color:var(--sidebar-accent)]"
    >
      <PriorityBadge priority={issue.priority} />
      <span className="shrink-0 font-mono text-[11px] text-[color:var(--muted-foreground)]">
        {issue.id}
      </span>
      <span className="min-w-0 flex-1 truncate text-[13px]">{issue.title}</span>
      {warning !== undefined ? (
        <span className="flex shrink-0 items-center gap-1 text-[11px] text-[color:var(--danger)]">
          <CircleAlert aria-hidden="true" className="size-3" />
          {warning}
        </span>
      ) : null}
    </button>
  )
}
