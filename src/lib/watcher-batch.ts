/**
 * Pure helpers for the watcher's batch contract (wave Collier-Native-01,
 * epic B). The Rust watcher (`src-tauri/src/beads/watch_batch.rs`) sends
 * one `beads-watcher-batch` event per reconciliation, numbered per
 * watcher session. The frontend applies each batch once, in order:
 *
 *   - `classifyBatch` drops old sessions and replays, and spots gaps
 *     (a missed batch), which `watcherResync` heals without a bd call.
 *   - `lib/workspace-rows` writes the rows of an applied batch.
 *   - `dependentQueryFilter` says which other queries a batch makes
 *     stale, by the kind of change Rust reports (B06).
 */
import type { ChangeCategories, WatcherBatch } from '@/lib/bindings'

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
 * of `categories` to `changedIds` in `cwd`. The rows loader
 * (`['beads', 'rows', cwd]`) never is: batches write the rows
 * themselves. A store change is a write the list can't explain, so
 * every other view of the workspace reloads.
 */
export function isStaleAfter(
  queryKey: readonly unknown[],
  cwd: string,
  categories: ChangeCategories,
  changedIds: ReadonlySet<string>
): boolean {
  const [root, kind, repo, detail] = queryKey
  if (root !== 'beads' || repo !== cwd) return false
  // The rows and the facets come with the batches themselves (E05).
  if (kind === 'rows' || kind === 'facets') return false
  if (kind === 'list') {
    // A gate is no list row: creating or closing one shows up as a
    // dependency change of the issue it blocks. If that lands in the
    // same batch as row edits, Rust drops `store` (B06), so the
    // dependency change has to refetch the gates on its own.
    if (isGateList(queryKey)) return categories.store || categories.dependencies
    return categories.rows || categories.store
  }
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
