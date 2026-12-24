import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WatcherBatch } from '@/lib/bindings'
import {
  applyBatchToRows,
  getWorkspaceRows,
  rowsMark,
} from '@/lib/workspace-rows'
import { issueRow } from '@/test/issue-rows'
import {
  appliedPosition,
  receiveBatch,
  reconcilePosition,
  resetWatcherSyncForTests,
  seedWorkspace,
  type WatcherSyncDeps,
} from '@/lib/watcher-sync'

const batch = (
  revision: number,
  kind: WatcherBatch['kind'] = 'delta',
  session = 1,
  repoPath = '/r'
): WatcherBatch => ({
  repoPath,
  session,
  revision,
  kind,
  upserts: [],
  created: [],
  deleted: [],
  pending: [],
  activity: [],
  categories: {
    rows: false,
    dependencies: false,
    labels: false,
    comments: false,
    store: false,
  },
})

/** A promise the test settles by hand. */
function deferred() {
  let resolve!: () => void
  let reject!: (error: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function deps(apply: WatcherSyncDeps['apply'] = () => undefined) {
  return {
    apply: vi.fn(apply),
    resync: vi.fn(() => Promise.resolve(true)),
    onOutcome: vi.fn(),
  }
}

beforeEach(() => resetWatcherSyncForTests())

describe('receiveBatch', () => {
  it('applies a slow baseline before the delta after it', async () => {
    const gate = deferred()
    const order: number[] = []
    const d = deps(async b => {
      if (b.kind === 'baseline') await gate.promise
      order.push(b.revision)
    })
    const first = receiveBatch(batch(1, 'baseline'), d)
    const second = receiveBatch(batch(2), d)
    await Promise.resolve()
    expect(order).toEqual([])
    gate.resolve()
    await Promise.all([first, second])
    expect(order).toEqual([1, 2])
    expect(appliedPosition('/r')).toEqual({ session: 1, revision: 2 })
  })

  it('counts a batch as applied only after it was written', async () => {
    const gate = deferred()
    const d = deps(() => gate.promise)
    const done = receiveBatch(batch(1, 'baseline'), d)
    await Promise.resolve()
    expect(appliedPosition('/r')).toBeUndefined()
    gate.resolve()
    await done
    expect(appliedPosition('/r')).toEqual({ session: 1, revision: 1 })
  })

  it('does not count a batch that failed and asks for the snapshot', async () => {
    const d = deps()
    await receiveBatch(batch(1, 'baseline'), d)
    d.apply.mockImplementationOnce(() => {
      throw new Error('cache write failed')
    })
    await receiveBatch(batch(2), d)
    expect(appliedPosition('/r')).toEqual({ session: 1, revision: 1 })
    expect(d.resync).toHaveBeenCalledWith('/r')
    expect(d.onOutcome).toHaveBeenLastCalledWith(
      'failed',
      expect.objectContaining({ revision: 2 }),
      expect.any(Error)
    )
    // The delta after the failed one is a gap, not the next in line.
    await receiveBatch(batch(3), d)
    expect(d.apply).toHaveBeenCalledTimes(2)
    // The resent snapshot heals it.
    await receiveBatch(batch(3, 'baseline'), d)
    expect(appliedPosition('/r')).toEqual({ session: 1, revision: 3 })
  })

  it('drops replays and asks once for a gap', async () => {
    const d = deps()
    d.resync.mockImplementation(() => new Promise(() => undefined))
    await receiveBatch(batch(1, 'baseline'), d)
    await receiveBatch(batch(1), d)
    await receiveBatch(batch(3), d)
    await receiveBatch(batch(4), d)
    expect(d.apply).toHaveBeenCalledTimes(1)
    expect(d.resync).toHaveBeenCalledTimes(1)
    expect(d.onOutcome.mock.calls.map(call => call[0])).toEqual([
      'applied',
      'stale',
      'gap',
      'gap',
    ])
  })

  it('keeps workspaces apart', async () => {
    const gate = deferred()
    const d = deps(b => (b.repoPath === '/a' ? gate.promise : undefined))
    const slow = receiveBatch(batch(1, 'baseline', 1, '/a'), d)
    await receiveBatch(batch(1, 'baseline', 2, '/b'), d)
    expect(appliedPosition('/b')).toEqual({ session: 2, revision: 1 })
    expect(appliedPosition('/a')).toBeUndefined()
    gate.resolve()
    await slow
    expect(appliedPosition('/a')).toEqual({ session: 1, revision: 1 })
  })
})

describe('reconcilePosition', () => {
  it('asks for the snapshot when the last batch was lost', async () => {
    const d = deps()
    await receiveBatch(batch(1, 'baseline'), d)
    await reconcilePosition('/r', { session: 1, revision: 2 }, d)
    expect(d.resync).toHaveBeenCalledWith('/r')
  })

  it('is quiet when the frontend is level or the watcher restarted behind', async () => {
    const d = deps()
    await receiveBatch(batch(2, 'baseline'), d)
    await reconcilePosition('/r', { session: 1, revision: 2 }, d)
    await reconcilePosition('/r', { session: 1, revision: 1 }, d)
    await reconcilePosition('/r', null, d)
    expect(d.resync).not.toHaveBeenCalled()
  })

  it('compares after the batches already queued', async () => {
    const gate = deferred()
    const d = deps(() => gate.promise)
    const pending = receiveBatch(batch(1, 'baseline'), d)
    const check = reconcilePosition('/r', { session: 1, revision: 1 }, d)
    gate.resolve()
    await Promise.all([pending, check])
    expect(d.resync).not.toHaveBeenCalled()
  })

  it('waits for a batch on its way before it heals', async () => {
    const d = deps()
    await receiveBatch(batch(1, 'baseline'), d)
    // The batch that explains the difference arrives while settling.
    await reconcilePosition('/r', { session: 1, revision: 2 }, d, () =>
      receiveBatch(batch(2), d)
    )
    expect(d.resync).not.toHaveBeenCalled()
    await reconcilePosition('/r', { session: 1, revision: 3 }, d, () =>
      Promise.resolve()
    )
    expect(d.resync).toHaveBeenCalledTimes(1)
  })

  it('asks when nothing was applied yet or a newer session runs', async () => {
    const d = deps()
    await reconcilePosition('/r', { session: 1, revision: 1 }, d)
    expect(d.resync).toHaveBeenCalledTimes(1)
    resetWatcherSyncForTests()
    await receiveBatch(batch(5, 'baseline'), d)
    await reconcilePosition('/r', { session: 2, revision: 1 }, d)
    expect(d.resync).toHaveBeenCalledTimes(2)
  })
})

describe('seedWorkspace', () => {
  it('fills the rows store unless a batch arrived since the load started', () => {
    const mark = rowsMark('/r')
    expect(seedWorkspace('/r', [issueRow({ id: 'a' })], mark)).toBe(true)
    expect(getWorkspaceRows('/r')?.map(row => row.id)).toEqual(['a'])
    applyBatchToRows({ ...batch(1, 'baseline'), upserts: [issueRow()] })
    expect(seedWorkspace('/r', [], mark)).toBe(false)
    expect(getWorkspaceRows('/r')).toHaveLength(1)
  })
})
