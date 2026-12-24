/**
 * Pure helpers for the watcher's batch contract (wave Collier-Native-01,
 * epic B). The Rust watcher (`src-tauri/src/beads/watch_batch.rs`) sends
 * one `beads-watcher-batch` event per reconciliation, numbered per
 * watcher session. The frontend applies each batch once, in order:
 *
 *   - `classifyBatch` drops old sessions and replays, and spots gaps
 *     (a missed batch), which `watcherResync` heals without a bd call.
 *   - `applyRows` patches a cached list in one pass and keeps the
 *     object of every untouched row, so React skips those rows.
 *   - `dependentQueryFilter` says which other queries a batch makes
 *     stale, by the kind of change Rust reports (B06).
 */
import type { ChangeCategories, WatcherBatch } from '@/lib/bindings'
import type { IssueRow } from '@/lib/tauri-bindings'
import { sameIssueRow } from '@/lib/issue-row'

/** The event the Rust watcher sends (`WATCHER_BATCH_EVENT`). */
export const WATCHER_BATCH_EVENT = 'beads-watcher-batch'

export interface BatchPosition {
  session: number
  revision: number
}

/**
 * What to do with an incoming batch, given the last one applied for
 * its workspace:
 *   - `apply`: next in line (or a baseline, which needs no history).
 *   - `stale`: an older session or a revision already applied.
 *   - `gap`: a delta that doesn't follow the last applied revision;
 *     ask for a baseline instead of guessing.
 */
export function classifyBatch(
  last: BatchPosition | undefined,
  batch: Pick<WatcherBatch, 'session' | 'revision' | 'kind'>
): 'apply' | 'stale' | 'gap' {
  if (last !== undefined && batch.session < last.session) return 'stale'
  const sameSession = last !== undefined && batch.session === last.session
  if (batch.kind === 'baseline') {
    return sameSession && batch.revision < last.revision ? 'stale' : 'apply'
  }
  if (!sameSession) return 'gap'
  if (batch.revision <= last.revision) return 'stale'
  return batch.revision === last.revision + 1 ? 'apply' : 'gap'
}

/**
 * Patch `list` with a delta in one pass: replace upserted rows in
 * place, drop deleted ones and append ids the list lacks (new
 * issues, in batch order). With `order` (bd's id order, sent when
 * that placement would differ from it) the rows are then put in
 * that order; a row the order doesn't name keeps its place at the
 * end. Returns `list` itself when nothing in it changed, and keeps
 * every untouched row object.
 */
export function applyRows(
  list: readonly IssueRow[],
  upserts: ReadonlyMap<string, IssueRow>,
  deleted: ReadonlySet<string>,
  order?: readonly string[] | null
): IssueRow[] {
  let changed = false
  const seen = new Set<string>()
  const next: IssueRow[] = []
  for (const row of list) {
    if (deleted.has(row.id)) {
      changed = true
      continue
    }
    const upsert = upserts.get(row.id)
    seen.add(row.id)
    if (upsert !== undefined && upsert !== row) {
      changed = true
      next.push(upsert)
    } else {
      next.push(row)
    }
  }
  for (const [id, issue] of upserts) {
    if (!seen.has(id) && !deleted.has(id)) {
      changed = true
      next.push(issue)
    }
  }
  if (order == null) return changed ? next : (list as IssueRow[])
  const ordered = inOrder(next, order)
  const same = !changed && ordered.every((row, index) => row === list[index])
  return same ? (list as IssueRow[]) : ordered
}

/** `rows` in the order of `ids`; rows `ids` doesn't name come last. */
function inOrder(
  rows: readonly IssueRow[],
  ids: readonly string[]
): IssueRow[] {
  const byId = new Map(rows.map(row => [row.id, row]))
  const ordered: IssueRow[] = []
  for (const id of ids) {
    const row = byId.get(id)
    if (row !== undefined) {
      ordered.push(row)
      byId.delete(id)
    }
  }
  for (const row of rows) {
    if (byId.has(row.id)) ordered.push(row)
  }
  return ordered
}

/**
 * Replace `list` with a baseline, but reuse the cached object of
 * every row that didn't change (compared field by field,
 * `sameIssueRow`) and keep the rows `keep` names
 * (issues with a write in flight) as the cache holds them.
 */
export function applyBaseline(
  list: readonly IssueRow[] | undefined,
  rows: readonly IssueRow[],
  keep: (id: string) => boolean
): IssueRow[] {
  const cached = new Map((list ?? []).map(row => [row.id, row]))
  return rows.map(row => {
    const old = cached.get(row.id)
    if (old === undefined) return row
    if (keep(row.id)) return old
    return sameIssueRow(old, row) ? old : row
  })
}

/** Categories of several batches together (a flush covers a burst). */
export function mergeCategories(
  a: ChangeCategories,
  b: ChangeCategories
): ChangeCategories {
  return {
    rows: a.rows || b.rows,
    dependencies: a.dependencies || b.dependencies,
    labels: a.labels || b.labels,
    comments: a.comments || b.comments,
    store: a.store || b.store,
  }
}

export const NO_CHANGES: ChangeCategories = {
  rows: false,
  dependencies: false,
  labels: false,
  comments: false,
  store: false,
}

/**
 * True for a list query without filters, i.e. one that holds exactly
 * what the watcher reads (`bd list --all`). Unset filter dimensions
 * stay `undefined` in the key.
 */
export function isUnfilteredList(queryKey: readonly unknown[]): boolean {
  const filters = queryKey[3]
  return (
    typeof filters === 'object' &&
    filters !== null &&
    Object.values(filters).every(value => value === undefined)
  )
}

/** The gate list (`--type gate`), which `bd list --all` never shows. */
export function isGateList(queryKey: readonly unknown[]): boolean {
  const filters = queryKey[3] as { issueType?: unknown } | undefined
  const types = filters?.issueType
  return Array.isArray(types) && types.length > 0
    ? types.every(type => type === 'gate')
    : false
}

/** Views a row change can show (titles, statuses, membership). */
const ROW_VIEWS = new Set([
  'ready',
  'blocked',
  'graph',
  'depList',
  'depTree',
  'dependents',
  'search',
  'swarms',
  'epics',
])

/** Views that only change with the store itself, or outside bd. */
const EXTERNAL_VIEWS = new Set(['sync-status', 'worktrees'])

/**
 * Whether a `['beads', kind, cwd, …]` query is stale after changes
 * of `categories` to `changedIds` in `cwd`. The unfiltered list
 * never is: batches patch it in place. A store change is a write the
 * list can't explain, so it keeps the old broad reload for the
 * workspace (every view but the patched list).
 */
export function isStaleAfter(
  queryKey: readonly unknown[],
  cwd: string,
  categories: ChangeCategories,
  changedIds: ReadonlySet<string>
): boolean {
  const [root, kind, repo, detail] = queryKey
  if (root !== 'beads' || repo !== cwd) return false
  if (kind === 'list') {
    if (isUnfilteredList(queryKey)) return false
    // A gate is no list row: creating or closing one shows up as a
    // dependency change of the issue it blocks. If that lands in the
    // same batch as row edits, Rust drops `store` (B06), so the
    // dependency change has to refetch the gates on its own.
    if (isGateList(queryKey)) return categories.store || categories.dependencies
    return categories.rows || categories.store
  }
  // Facets come with the batches themselves (E05).
  if (kind === 'facets') return false
  if (categories.store) return true
  if (EXTERNAL_VIEWS.has(kind as string) || kind === 'gates') return false
  if (kind === 'show') {
    // A dependency change shows up in the detail of both ends.
    return categories.dependencies || changedIds.has(detail as string)
  }
  if (kind === 'comments') {
    return categories.comments && changedIds.has(detail as string)
  }
  if (kind === 'history') return changedIds.has(detail as string)
  if (kind === 'labels') return categories.labels
  if (kind === 'statuses') return false
  if (ROW_VIEWS.has(kind as string)) return categories.rows
  // Unknown view: refetch rather than show stale data.
  return categories.rows
}
