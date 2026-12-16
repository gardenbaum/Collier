/**
 * Activity feed (Collier wave «Ein Datenbestand, ein Blick», package
 * 4b): what changed in the workspace, derived from the watcher's
 * per-issue events. Each event is diffed against the issue as the
 * list cache held it just before, so the feed costs no extra bd call.
 *
 * `bd list --json` carries no "changed by" field, so the feed groups
 * by issue and time window instead of by actor: changes to one issue
 * within `MERGE_WINDOW_MS` collapse into one entry.
 */
import type { Issue } from '@/lib/bindings'
import { priorityNumber } from '@/lib/issue-filter'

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

const SCALAR_FIELDS: readonly ScalarField[] = [
  'status',
  'priority',
  'assignee',
  'title',
  'issue_type',
  'parent',
]

const DETAIL_FIELDS: readonly DetailField[] = [
  'description',
  'notes',
  'design',
  'acceptance_criteria',
]

function scalar(issue: Issue, field: ScalarField): string | null {
  const value = issue[field]
  if (value === undefined || value === null || value === '') return null
  if (field === 'priority') return `P${priorityNumber(value)}`
  return String(value)
}

function labelNames(issue: Issue): string[] {
  return (issue.labels ?? []).map(label =>
    typeof label === 'string' ? label : label.name
  )
}

function text(value: string | null | undefined): string {
  return value ?? ''
}

/**
 * The visible differences between two versions of an issue. Empty
 * when nothing the feed shows changed.
 */
export function diffIssue(prev: Issue, next: Issue): ActivityChange[] {
  const changes: ActivityChange[] = []
  for (const field of SCALAR_FIELDS) {
    const from = scalar(prev, field)
    const to = scalar(next, field)
    if (from !== to) changes.push({ field, from, to })
  }
  const before = new Set(labelNames(prev))
  const after = new Set(labelNames(next))
  const added = [...after].filter(name => !before.has(name)).sort()
  const removed = [...before].filter(name => !after.has(name)).sort()
  if (added.length > 0 || removed.length > 0) {
    changes.push({ field: 'labels', added, removed })
  }
  const names = DETAIL_FIELDS.filter(
    field => text(prev[field]) !== text(next[field])
  )
  if (names.length > 0) changes.push({ field: 'details', names })
  return changes
}

let sequence = 0

function entry(
  issueId: string,
  title: string,
  kind: ActivityKind,
  at: number,
  changes: ActivityChange[]
): ActivityEntry {
  sequence += 1
  return {
    key: `${issueId}:${at}:${sequence}`,
    issueId,
    title,
    kind,
    at,
    changes,
  }
}

/**
 * The feed entry for a created/updated event, or `null` when the
 * event shows nothing new (the watcher re-sent an unchanged issue).
 * `prev` is the issue as the list cache held it before the event;
 * without it an update can only be reported as "changed".
 */
export function activityForUpsert(
  prev: Issue | undefined,
  next: Issue,
  at: number,
  wasCreated: boolean
): ActivityEntry | null {
  if (prev === undefined) {
    return entry(
      next.id,
      next.title,
      wasCreated ? 'created' : 'updated',
      at,
      []
    )
  }
  const changes = diffIssue(prev, next)
  if (changes.length === 0 && prev.updated_at === next.updated_at) return null
  return entry(next.id, next.title, 'updated', at, changes)
}

export function activityForDelete(
  issueId: string,
  prev: Issue | undefined,
  at: number
): ActivityEntry {
  return entry(issueId, prev?.title ?? issueId, 'deleted', at, [])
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
