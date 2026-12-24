/**
 * Agent overview — who works on what (Collier wave «Mensch und
 * Agenten im Blick», package 2).
 *
 * The rules live in Rust (`beads/insights.rs`, Native-01 D04): who
 * counts as an agent, when a claim is orphaned, what ready work is
 * "next" for whom and which streams can run in parallel. Rust answers
 * with issue ids; this module resolves them against the issue dataset
 * the frontend already holds, for display.
 */
import type { AgentInsights, LeaseState } from '@/lib/bindings'
import type { IssueRow } from '@/lib/tauri-bindings'

export interface AgentWork {
  issue: IssueRow
  /** Whole hours since the last write. */
  hours: number
  orphaned: boolean
  /** bd 1.4 claim lease on this machine. */
  lease: LeaseState
}

export interface AgentSummary {
  /** Assignee name; '' collects in-progress work nobody holds. */
  assignee: string
  inProgress: AgentWork[]
  /** Epoch ms of the newest write among the in-progress issues. */
  lastChange: number | null
  orphanedCount: number
  /** Ready issues already assigned to this assignee, not started. */
  next: IssueRow[]
}

export interface ParallelGroup {
  /** Epic id; '' for issues without a parent. */
  epic: string
  /** Epic title when the epic is in the dataset. */
  title: string | null
  issues: IssueRow[]
}

export interface AgentOverview {
  agents: AgentSummary[]
  parallel: ParallelGroup[]
}

export const EMPTY_OVERVIEW: AgentOverview = { agents: [], parallel: [] }

/** Ids → issues; an id the dataset doesn't hold (yet) is skipped. */
export function issueLookup(
  issues: readonly IssueRow[]
): (ids: readonly string[]) => IssueRow[] {
  const byId = new Map(issues.map(issue => [issue.id, issue]))
  return ids =>
    ids.flatMap(id => {
      const issue = byId.get(id)
      return issue === undefined ? [] : [issue]
    })
}

/** The Rust evaluation with its ids resolved to issues. */
export function resolveOverview(
  insights: AgentInsights,
  issues: readonly IssueRow[]
): AgentOverview {
  const resolve = issueLookup(issues)
  const byId = new Map(issues.map(issue => [issue.id, issue]))
  return {
    agents: insights.agents.map(agent => ({
      assignee: agent.assignee,
      inProgress: agent.inProgress.flatMap(work => {
        const issue = byId.get(work.id)
        return issue === undefined
          ? []
          : [
              {
                issue,
                hours: work.hours,
                orphaned: work.orphaned,
                lease: work.lease,
              },
            ]
      }),
      lastChange: agent.lastChangeMs ?? null,
      orphanedCount: agent.orphanedCount,
      next: resolve(agent.next),
    })),
    parallel: insights.parallel.map(group => ({
      epic: group.epic,
      title: group.title ?? null,
      issues: resolve(group.ids),
    })),
  }
}
