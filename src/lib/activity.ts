/**
 * Activity feed (Collier wave «Ein Datenbestand, ein Blick», package
 * 4b): what changed in the workspace. Since Collier-Native-01 (B03)
 * the Rust watcher computes the entries; this module turns them into
 * feed entries and collapses them for display.
 *
 * `bd list --json` carries no "changed by" field, so the feed groups
 * by issue and time window instead of by actor: changes to one issue
 * within `MERGE_WINDOW_MS` collapse into one entry.
 */
import type { ActivityRecord } from '@/lib/bindings'

export type ScalarField =
  'status' | 'priority' | 'assignee' | 'title' | 'issue_type' | 'parent'

export type DetailField =
  'description' | 'notes' | 'design' | 'acceptance_criteria'

export type ActivityChange =
  | { field: ScalarField; from: string | null; to: string | null }
  | { field: 'labels'; added: string[]; removed: string[] }
  | { field: 'details'; names: DetailField[] }

export type ActivityKind = 'created' | 'updated' | 'deleted'

export interface ActivityEntry {
  /** Unique per entry (issue id + timestamp + sequence). */
  key: string
  issueId: string
  title: string
  kind: ActivityKind
  /** Epoch milliseconds of the watcher event (of the latest merged one). */
  at: number
  changes: ActivityChange[]
}

/** Changes to one issue this close together become one entry. */
export const MERGE_WINDOW_MS = 10 * 60_000

const DETAIL_FIELDS: readonly DetailField[] = [
  'description',
  'notes',
  'design',
  'acceptance_criteria',
]

let sequence = 0

/**
 * The feed entry for one activity record of a watcher batch. Rust
 * diffs each changed row against its own previous snapshot
 * (`watch_batch.rs`), so optimistic cache writes can't hide a change.
 */
export function activityFromRecord(
  record: ActivityRecord,
  at: number
): ActivityEntry {
  sequence += 1
  const changes = record.changes.map((change): ActivityChange => {
    if (change.field === 'labels') {
      return { field: 'labels', added: change.added, removed: change.removed }
    }
    if (change.field === 'details') {
      return { field: 'details', names: change.names }
    }
    return {
      field: change.field,
      from: change.from ?? null,
      to: change.to ?? null,
    }
  })
  return {
    key: `${record.issueId}:${at}:${sequence}`,
    issueId: record.issueId,
    title: record.title,
    kind: record.kind,
    at,
    changes,
  }
}

function mergeChanges(
  older: ActivityChange[],
  newer: ActivityChange[]
): ActivityChange[] {
  const merged: ActivityChange[] = []
  const fields = new Set([...older, ...newer].map(change => change.field))
  for (const field of fields) {
    const a = older.find(change => change.field === field)
    const b = newer.find(change => change.field === field)
    if (a === undefined || b === undefined) {
      merged.push((a ?? b) as ActivityChange)
      continue
    }
    if (a.field === 'labels' && b.field === 'labels') {
      const added = new Set(a.added)
      const removed = new Set(a.removed)
      for (const name of b.added) {
        if (removed.has(name)) removed.delete(name)
        else added.add(name)
      }
      for (const name of b.removed) {
        if (added.has(name)) added.delete(name)
        else removed.add(name)
      }
      if (added.size > 0 || removed.size > 0) {
        merged.push({
          field: 'labels',
          added: [...added].sort(),
          removed: [...removed].sort(),
        })
      }
    } else if (a.field === 'details' && b.field === 'details') {
      const names = DETAIL_FIELDS.filter(
        name => a.names.includes(name) || b.names.includes(name)
      )
      merged.push({ field: 'details', names })
    } else if ('from' in a && 'to' in b) {
      if (a.from !== b.to)
        merged.push({ field: a.field, from: a.from, to: b.to })
    }
  }
  return merged
}

/**
 * Collapse the feed (newest first) for display: consecutive changes
 * to the same issue, each within `MERGE_WINDOW_MS` of the previous
 * one, become one entry with each field's earliest "from" and latest
 * "to". A group that starts with the creation stays "created";
 * deletions never merge. A merged update whose changes cancel out
 * (open → closed → open) disappears, unless one of its updates
 * changed only fields the feed does not show.
 */
export function collapseActivity(
  entries: readonly ActivityEntry[]
): ActivityEntry[] {
  // `unknown`: some update in the group changed only fields the feed
  // does not show (e.g. a new comment). Such a group always stays,
  // even when its known changes cancel out.
  const groups: {
    entry: ActivityEntry
    oldest: number
    unknown: boolean
  }[] = []
  const isUnknown = (entry: ActivityEntry) =>
    entry.kind === 'updated' && entry.changes.length === 0
  for (const next of entries) {
    const last = groups[groups.length - 1]
    if (
      last !== undefined &&
      last.entry.issueId === next.issueId &&
      last.entry.kind !== 'deleted' &&
      next.kind !== 'deleted' &&
      last.oldest - next.at <= MERGE_WINDOW_MS
    ) {
      const created = next.kind === 'created' || last.entry.kind === 'created'
      last.entry = {
        ...last.entry,
        kind: created ? 'created' : 'updated',
        changes: created ? [] : mergeChanges(next.changes, last.entry.changes),
      }
      last.oldest = next.at
      last.unknown ||= isUnknown(next)
      continue
    }
    groups.push({ entry: next, oldest: next.at, unknown: isUnknown(next) })
  }
  return groups
    .filter(
      group =>
        group.unknown ||
        group.entry.kind !== 'updated' ||
        group.entry.changes.length > 0
    )
    .map(group => group.entry)
}
