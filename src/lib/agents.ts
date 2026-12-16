/**
 * Agent overview — who works on what, derived from the shared issue
 * dataset and `bd ready` (Collier wave «Mensch und Agenten im Blick»,
 * package 2).
 *
 * bd has no notion of an agent: an assignee is whoever claimed an
 * issue (`bd update --claim` sets the actor as assignee and moves the
 * issue to `in_progress`). So an "agent" here is an assignee, human or
 * not, and the overview answers three questions per assignee:
 *
 *   - what is in progress, and when did any of it last change;
 *   - which claims look orphaned: in progress, untouched for the
 *     configured number of hours (default 24, see
 *     `agent-prefs-store`). "Untouched" is `updated_at` (falling back
 *     to `created_at`), the same clock «Braucht dich» uses;
 *   - what ready work is already assigned to them next.
 *
 * Plus the work nobody holds yet that can be started in parallel:
 * ready, open, unassigned issues (no open blockers, by `bd ready`),
 * grouped by their epic so independent streams are visible at a
 * glance. Epics and gates are containers or waits, not work, and are
 * left out.
 */
import type { Issue } from '@/lib/bindings'
import { priorityNumber } from '@/lib/issue-filter'

const HOUR_MS = 60 * 60 * 1000

/** Epoch ms of the issue's last write, or null without a date. */
export function touchedAt(issue: Issue): number | null {
  const at = Date.parse(issue.updated_at ?? issue.created_at)
  return Number.isNaN(at) ? null : at
}

/** Whole hours since the issue's last write, or null without a date. */
export function hoursSinceTouched(issue: Issue, now: number): number | null {
  const at = touchedAt(issue)
  return at === null ? null : Math.floor((now - at) / HOUR_MS)
}

/** In progress and untouched for at least `orphanHours`. */
export function isOrphaned(
  issue: Issue,
  now: number,
  orphanHours: number
): boolean {
  if (issue.status !== 'in_progress') return false
  const hours = hoursSinceTouched(issue, now)
  return hours !== null && hours >= orphanHours
}

export interface AgentWork {
  issue: Issue
  /** Hours since the last write; null without a date. */
  hours: number | null
  orphaned: boolean
}

export interface AgentSummary {
  /** Assignee name; '' collects in-progress work nobody holds. */
  assignee: string
  inProgress: AgentWork[]
  /** Epoch ms of the newest write among the in-progress issues. */
  lastChange: number | null
  orphanedCount: number
  /** Ready issues already assigned to this assignee, not started. */
  next: Issue[]
}

export interface ParallelGroup {
  /** Epic id; '' for issues without a parent. */
  epic: string
  /** Epic title when the epic is in the dataset. */
  title: string | null
  issues: Issue[]
}

export interface AgentOverview {
  agents: AgentSummary[]
  parallel: ParallelGroup[]
}

export interface AgentOverviewInput {
  issues: readonly Issue[]
  ready: readonly Issue[]
  now: number
  orphanHours: number
  /** Most ready issues listed per assignee under "next". */
  nextLimit?: number
}

const NOT_WORK = new Set(['epic', 'gate'])

function byPriorityThenId(a: Issue, b: Issue): number {
  return (
    priorityNumber(a.priority) - priorityNumber(b.priority) ||
    a.id.localeCompare(b.id)
  )
}

function assigneeOf(issue: Issue): string {
  return issue.assignee?.trim() ?? ''
}

/**
 * Per-assignee summaries and the parallel-workable ready issues.
 * Assignees sort by orphaned claims, then in-progress count, then
 * name; the unassigned bucket comes last. Ready issues that are not
 * `open` (bd versions differ on whether `ready` lists in-progress
 * work) are ignored.
 */
export function buildAgentOverview({
  issues,
  ready,
  now,
  orphanHours,
  nextLimit = 3,
}: AgentOverviewInput): AgentOverview {
  const agents = new Map<string, AgentSummary>()
  const agentFor = (assignee: string): AgentSummary => {
    let agent = agents.get(assignee)
    if (agent === undefined) {
      agent = {
        assignee,
        inProgress: [],
        lastChange: null,
        orphanedCount: 0,
        next: [],
      }
      agents.set(assignee, agent)
    }
    return agent
  }

  for (const issue of issues) {
    if (issue.status !== 'in_progress') continue
    const agent = agentFor(assigneeOf(issue))
    const orphaned = isOrphaned(issue, now, orphanHours)
    const at = touchedAt(issue)
    agent.inProgress.push({
      issue,
      hours: hoursSinceTouched(issue, now),
      orphaned,
    })
    if (orphaned) agent.orphanedCount += 1
    if (at !== null && (agent.lastChange === null || at > agent.lastChange)) {
      agent.lastChange = at
    }
  }

  const titles = new Map(issues.map(i => [i.id, i.title]))
  const groups = new Map<string, Issue[]>()
  for (const issue of [...ready].sort(byPriorityThenId)) {
    if (issue.status !== 'open' || NOT_WORK.has(issue.issue_type)) continue
    const assignee = assigneeOf(issue)
    if (assignee !== '') {
      const agent = agentFor(assignee)
      if (agent.next.length < nextLimit) agent.next.push(issue)
      continue
    }
    const epic = issue.parent ?? ''
    const group = groups.get(epic)
    if (group === undefined) groups.set(epic, [issue])
    else group.push(issue)
  }

  for (const agent of agents.values()) {
    agent.inProgress.sort(
      (a, b) =>
        Number(b.orphaned) - Number(a.orphaned) ||
        (b.hours ?? 0) - (a.hours ?? 0) ||
        a.issue.id.localeCompare(b.issue.id)
    )
  }

  const sortedAgents = [...agents.values()].sort(
    (a, b) =>
      Number(a.assignee === '') - Number(b.assignee === '') ||
      b.orphanedCount - a.orphanedCount ||
      b.inProgress.length - a.inProgress.length ||
      a.assignee.localeCompare(b.assignee)
  )

  const parallel = [...groups.entries()]
    .map(([epic, list]) => ({
      epic,
      title: epic === '' ? null : (titles.get(epic) ?? null),
      issues: list,
    }))
    .sort(
      (a, b) =>
        Number(a.epic === '') - Number(b.epic === '') ||
        b.issues.length - a.issues.length ||
        a.epic.localeCompare(b.epic)
    )

  return { agents: sortedAgents, parallel }
}
