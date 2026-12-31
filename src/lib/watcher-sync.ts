/**
 * Applies the Rust watcher's batches in order (wave Collier-Native-02,
 * epic C). One queue per workspace: a batch is classified against
 * the last batch *applied* there, written, and only then counted as
 * applied. Nothing here knows React or the query cache; the caller
 * passes how to write a batch and how to ask Rust for a resync, so
 * the ordering rules are testable alone. The rows of a first load
 * come through here too (`seedWorkspace`), so the sync path is the
 * only writer of the rows store.
 *
 *   - Batches of one workspace never overlap: a baseline that waits
 *     on the cache can't be overtaken by the delta after it.
 *   - A batch that fails to apply is not counted. The watcher is
 *     asked for its snapshot again instead.
 *   - A gap (a missed batch) asks for the snapshot too. So does
 *     `reconcilePosition`, for the gap no later batch reveals: the
 *     last batch of a burst got lost.
 */
import type { WatcherBatch } from '@/lib/bindings'
import type { IssueRow } from '@/lib/tauri-bindings'
import { classifyBatch, type BatchPosition } from '@/lib/watcher-batch'
import { seedRows } from '@/lib/workspace-rows'

export interface WatcherSyncDeps {
  /** Write `batch` where the UI reads it. A throw means: not applied. */
  apply: (batch: WatcherBatch) => Promise<void> | void
  /** Ask Rust to send its snapshot again as a baseline (no bd call). */
  resync: (cwd: string) => Promise<unknown>
  /** What happened to a batch, for diagnostics. */
  onOutcome?: (
    outcome: 'applied' | 'stale' | 'gap' | 'failed',
    batch: WatcherBatch,
    error?: unknown
  ) => void
}

/** The last batch applied per workspace. */
const applied = new Map<string, BatchPosition>()
/** The tail of each workspace's queue. */
const queues = new Map<string, Promise<void>>()
/** Workspaces with a resync request in flight. */
const resyncing = new Set<string>()

/** The last batch applied for `cwd`, if any. */
export function appliedPosition(cwd: string): BatchPosition | undefined {
  return applied.get(cwd)
}

function enqueue(cwd: string, step: () => Promise<void>): Promise<void> {
  const tail = (queues.get(cwd) ?? Promise.resolve()).then(step)
  queues.set(cwd, tail)
  void tail.then(() => {
    if (queues.get(cwd) === tail) queues.delete(cwd)
  })
  return tail
}

function requestResync(
  cwd: string,
  deps: Pick<WatcherSyncDeps, 'resync'>
): void {
  if (resyncing.has(cwd)) return
  resyncing.add(cwd)
  void Promise.resolve()
    .then(() => deps.resync(cwd))
    .catch(() => undefined)
    .finally(() => resyncing.delete(cwd))
}

/**
 * Take a batch from the watcher. Resolves once it is applied or
 * dropped; batches of one workspace are handled in arrival order.
 */
export function receiveBatch(
  batch: WatcherBatch,
  deps: WatcherSyncDeps
): Promise<void> {
  const cwd = batch.repoPath
  return enqueue(cwd, async () => {
    const verdict = classifyBatch(applied.get(cwd), batch)
    if (verdict === 'stale') {
      deps.onOutcome?.('stale', batch)
      return
    }
    if (verdict === 'gap') {
      deps.onOutcome?.('gap', batch)
      requestResync(cwd, deps)
      return
    }
    try {
      await deps.apply(batch)
    } catch (error) {
      deps.onOutcome?.('failed', batch, error)
      requestResync(cwd, deps)
      return
    }
    applied.set(cwd, { session: batch.session, revision: batch.revision })
    deps.onOutcome?.('applied', batch)
  })
}

/**
 * Compare where Rust's watcher stands (`actual`, from
 * `watcherPosition`) with what was applied for `cwd`, after every
 * batch already queued. Asks for a resync when the watcher is ahead.
 * `null`: no watcher or no read yet, nothing to compare.
 *
 * The batch that explains the difference may still be on its way.
 * With `settle`, a difference is checked once more after it
 * resolves, and only then healed.
 */
export async function reconcilePosition(
  cwd: string,
  actual: BatchPosition | null,
  deps: Pick<WatcherSyncDeps, 'resync'>,
  settle?: () => Promise<void>
): Promise<void> {
  if (actual === null) return
  let behind = false
  await enqueue(cwd, async () => {
    const last = applied.get(cwd)
    behind =
      last === undefined ||
      last.session < actual.session ||
      (last.session === actual.session && last.revision < actual.revision)
  })
  if (!behind) return
  if (settle !== undefined) {
    await settle()
    return reconcilePosition(cwd, actual, deps)
  }
  requestResync(cwd, deps)
}

/**
 * Take the rows of a first load (`useBeadList`) that started when
 * `cwd` had taken `mark` batches (`rowsMark`). They fill the rows
 * store unless a batch arrived since: the batch is newer. Returns
 * whether the rows were taken. `cachedAt` marks rows from the start
 * cache (`seedRows`).
 */
export function seedWorkspace(
  cwd: string,
  rows: readonly IssueRow[],
  mark: number,
  cachedAt: string | null = null
): boolean {
  return seedRows(cwd, rows, mark, cachedAt)
}

/** Test helper: forget every applied batch and queue. */
export function resetWatcherSyncForTests(): void {
  applied.clear()
  queues.clear()
  resyncing.clear()
}
