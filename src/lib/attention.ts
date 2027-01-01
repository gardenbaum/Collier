/**
 * «Braucht dich» — what in a workspace waits for the user.
 *
 *   - a failed or conflicting sync with the Dolt remote
 *     (`useSyncStore`, frontend state);
 *   - open gates (`bd gate list`): a human decision, a timer or a CI
 *     wait holds a workflow step;
 *   - issues an agent labelled `human` (`bd human`): answered or
 *     dismissed right in the list;
 *   - overdue issues (`due_at` passed, not closed), issues stuck in
 *     `blocked` too long, and orphaned claims: decided in Rust
 *     (`beads/insights.rs`, Native-01 D04) with the thresholds of
 *     `beads/rules.rs` (a setting) and the same rules as the Agents
 *     view.
 */
import type { AttentionIssue, GateEntry, Issue } from '@/lib/bindings'
import type { IssueRow } from '@/lib/tauri-bindings'
import type { SyncRunRecord } from '@/store/sync-store'

export type AttentionItem =
  // A gate comes from `bd gate list`, which sends full issues; the
  // other kinds point at rows of the list.
  | { kind: 'gate'; issue: Issue }
  | { kind: 'sync'; record: SyncRunRecord }
  | { kind: 'overdue'; issue: IssueRow; days: number }
  | { kind: 'blocked'; issue: IssueRow; days: number }
  | { kind: 'orphaned'; issue: IssueRow; hours: number }
  | { kind: 'human'; issue: IssueRow; hours: number }

export interface AttentionInput {
  /** Rust's overdue, long-blocked and orphaned issues, in its order. */
  stale: readonly AttentionIssue[]
  issues: readonly IssueRow[]
  gates: readonly GateEntry[]
  sync: SyncRunRecord | undefined
}

/** A sync run that needs a look: conflict or error, not ok/busy. */
export function syncNeedsAttention(record: SyncRunRecord | undefined): boolean {
  return (
    record !== undefined && record.outcome !== 'ok' && record.outcome !== 'busy'
  )
}

/**
 * Everything that waits for the user, most urgent kind first: sync
 * problems, open gates, then Rust's overdue issues, long-blocked
 * issues and orphaned claims (each oldest first). Ids the dataset doesn't hold are skipped.
 */
export function collectAttention({
  stale,
  issues,
  gates,
  sync,
}: AttentionInput): AttentionItem[] {
  const items: AttentionItem[] = []
  if (syncNeedsAttention(sync) && sync !== undefined) {
    items.push({ kind: 'sync', record: sync })
  }
  for (const gate of gates) {
    if (!gate.isClosed) items.push({ kind: 'gate', issue: gate.issue })
  }
  const byId = new Map(issues.map(issue => [issue.id, issue]))
  for (const entry of stale) {
    const issue = byId.get(entry.id)
    if (issue === undefined) continue
    items.push(
      entry.kind === 'orphaned' || entry.kind === 'human'
        ? { kind: entry.kind, issue, hours: entry.hours }
        : { kind: entry.kind, issue, days: entry.days }
    )
  }
  return items
}
