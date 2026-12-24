import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { listen } from '@tauri-apps/api/event'
import { useWorkspaceStore } from '@/store/workspace-store'
import { useActivityStore } from '@/store/activity-store'
import { facetsOf } from '@/test/facets'
import type { Issue } from '@/lib/bindings'
import type { IssueRow } from '@/lib/tauri-bindings'

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

import { commands } from '@/lib/tauri-bindings'
import type { ChangeCategories, Facets, WatcherBatch } from '@/lib/bindings'
import {
  beginWrite,
  endWrite,
  resetWritesForTests,
} from '@/lib/issue-revisions'
import {
  confirmIssues,
  DEPENDENT_VIEWS_DELAY_MS,
  resetWatcherPositionsForTests,
  useBeadsRealtimeSync,
} from './useBeadsRealtimeSync'

// Capture every (eventName, handler) pair registered via
// listen(), keyed by event name so multiple listeners can be
// simulated at once. Tests simulate emits by looking up the
// matching handler and invoking it with a minimal Event<T>
// shape (the real @tauri-apps/api Event<T> carries { event,
// id, payload } — we only need `payload` for the handlers).
type ListenerCallback = Parameters<typeof listen>[1]
type Unlisten = () => void
const listeners = new Map<string, ListenerCallback>()
const unlistenFns = new Set<Unlisten>()

const mockedListen = vi.mocked(listen)

function makeIssue(overrides: Partial<IssueRow> = {}): IssueRow {
  return {
    id: 'beads-1',
    title: 'Sample',
    status: 'open',
    priority: 2,
    issue_type: 'task',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: null,
    closed_at: null,
    owner: null,
    labels: [],
    dependency_count: 0,
    dependent_count: 0,
    comment_count: 0,
    parent: null,
    external_ref: null,
    ...overrides,
  }
}

function emit(eventName: string, payload: unknown): void {
  const handler = listeners.get(eventName)
  if (!handler) {
    throw new Error(`no listener registered for ${eventName}`)
  }
  // Cast through `never` — the handler signature is generic
  // over T but we don't know T at the call site; the handler
  // only reads `evt.payload` so a structural cast is safe.
  handler({ event: eventName, id: 0, payload } as never)
}

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
}

function renderWithClient(qc: QueryClient) {
  return renderHook(() => useBeadsRealtimeSync(), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    ),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  resetWatcherPositionsForTests()
  resetWritesForTests()
  useActivityStore.setState({ byRepo: {} })
  listeners.clear()
  unlistenFns.clear()
  // Defensive: a previous test may have exposed the diag surface.
  // Clear it so the bump helper skips on tests that don't opt in.
  delete (globalThis as { __collierDiag__?: Record<string, number> })
    .__collierDiag__
  // Default mock: every listen() call registers the handler in
  // the shared map and returns a fake unlisten that clears it.
  mockedListen.mockImplementation(
    (eventName: string, handler: ListenerCallback) => {
      listeners.set(eventName, handler)
      const unlisten: Unlisten = () => {
        listeners.delete(eventName)
        unlistenFns.delete(unlisten)
      }
      unlistenFns.add(unlisten)
      return Promise.resolve(unlisten)
    }
  )
})

afterEach(() => {
  // Defensive: nothing should outlive its hook, but if a test
  // forgot to unmount, clear the leftovers so the next test
  // starts from a clean slate.
  listeners.clear()
  unlistenFns.clear()
})

const REPO = '/tmp/e2e-workspace'
const EVENT = 'beads-watcher-batch'
const SESSION = 7
const ALL: ChangeCategories = {
  rows: true,
  dependencies: true,
  labels: true,
  comments: true,
  store: true,
}
const NONE: ChangeCategories = {
  rows: false,
  dependencies: false,
  labels: false,
  comments: false,
  store: false,
}

function baseline(
  issues: IssueRow[],
  revision = 1,
  session = SESSION
): WatcherBatch {
  return {
    repoPath: REPO,
    session,
    revision,
    kind: 'baseline',
    upserts: issues,
    created: [],
    deleted: [],
    activity: [],
    categories: ALL,
  }
}

function delta(
  revision: number,
  {
    upserts = [],
    created = [],
    deleted = [],
    categories = { ...NONE, rows: true },
    activity = [],
    order = null,
    repoPath = REPO,
    session = SESSION,
  }: Partial<WatcherBatch> = {}
): WatcherBatch {
  return {
    repoPath,
    session,
    revision,
    kind: 'delta',
    upserts,
    created,
    deleted,
    order,
    activity,
    categories,
  }
}

function storeBatch(revision: number): WatcherBatch {
  return {
    ...delta(revision),
    kind: 'store',
    categories: { ...NONE, store: true },
  }
}

async function mount(qc: QueryClient) {
  useWorkspaceStore.setState({ repoPath: REPO })
  const view = renderWithClient(qc)
  await act(async () => {
    await Promise.resolve()
  })
  return view
}

async function send(batch: WatcherBatch) {
  await act(async () => {
    emit(EVENT, batch)
    await Promise.resolve()
  })
}

const LIST = ['beads', 'list', REPO, {}]
const list = (qc: QueryClient) => qc.getQueryData<IssueRow[]>(LIST)

describe('useBeadsRealtimeSync', () => {
  it('listens to the one batch event and stops on unmount', async () => {
    const qc = makeQueryClient()
    const { unmount } = await mount(qc)
    expect([...listeners.keys()]).toEqual([EVENT])
    unmount()
    expect(listeners.size).toBe(0)
  })

  it('discards a listener that resolves after the hook unmounts', async () => {
    let resolve: (fn: Unlisten) => void = () => undefined
    const late = vi.fn()
    mockedListen.mockImplementationOnce(
      () => new Promise<Unlisten>(r => (resolve = r))
    )
    const { unmount } = renderWithClient(makeQueryClient())
    unmount()
    await act(async () => {
      resolve(late)
      await Promise.resolve()
    })
    expect(late).toHaveBeenCalledOnce()
  })

  it('writes a baseline into the unfiltered list and keeps unchanged rows', async () => {
    const qc = makeQueryClient()
    const same = makeIssue({ id: 'a' })
    qc.setQueryData(LIST, [same, makeIssue({ id: 'b', title: 'old' })])
    await mount(qc)

    await send(
      baseline([makeIssue({ id: 'a' }), makeIssue({ id: 'b', title: 'new' })])
    )
    await vi.waitFor(() => expect(list(qc)?.[1]?.title).toBe('new'))
    expect(list(qc)?.[0]).toBe(same)
  })

  it('applies a 500-row delta to 10,000 rows with one list update', async () => {
    const qc = makeQueryClient()
    const rows = Array.from({ length: 10_000 }, (_, i) =>
      makeIssue({ id: `c-${i}` })
    )
    qc.setQueryData(LIST, rows)
    await mount(qc)
    await send(baseline(rows))
    const before = list(qc) ?? []

    let updates = 0
    const unsubscribe = qc.getQueryCache().subscribe(event => {
      if (
        event.type === 'updated' &&
        event.query.queryHash === JSON.stringify(LIST)
      ) {
        updates += 1
      }
    })
    const changed = rows
      .slice(0, 500)
      .map(row => ({ ...row, status: 'closed' }))
    await send(delta(2, { upserts: changed }))
    unsubscribe()

    expect(updates).toBe(1)
    const after = list(qc) ?? []
    expect(after).toHaveLength(10_000)
    expect(after[0]?.status).toBe('closed')
    expect(after[500]).toBe(before[500])
  })

  it('patches, appends and removes rows, also deleting from filtered lists', async () => {
    const qc = makeQueryClient()
    const filtered = ['beads', 'list', REPO, { status: ['open'] }]
    qc.setQueryData(LIST, [makeIssue({ id: 'a' }), makeIssue({ id: 'b' })])
    qc.setQueryData(filtered, [makeIssue({ id: 'b' })])
    // The drawer's detail of `b`: an `Issue`, not a list row.
    qc.setQueryData<Issue>(['beads', 'show', REPO, 'b'], {
      ...makeIssue({ id: 'b' }),
      description: 'Long text',
      dependencies: [],
    })
    await mount(qc)
    await send(baseline(list(qc) ?? []))

    await send(
      delta(2, {
        upserts: [makeIssue({ id: 'a', title: 'A2' }), makeIssue({ id: 'c' })],
        created: ['c'],
        deleted: ['b'],
      })
    )
    expect(list(qc)?.map(i => [i.id, i.title])).toEqual([
      ['a', 'A2'],
      ['c', 'Sample'],
    ])
    expect(qc.getQueryData(filtered)).toEqual([])
    expect(qc.getQueryData(['beads', 'show', REPO, 'b'])).toBeUndefined()
  })

  it('places a created row where the delta says bd lists it (A3)', async () => {
    const qc = makeQueryClient()
    qc.setQueryData(LIST, [])
    await mount(qc)
    await send(baseline([makeIssue({ id: 'a' }), makeIssue({ id: 'b' })]))

    await send(
      delta(2, {
        upserts: [makeIssue({ id: 'x' })],
        created: ['x'],
        order: ['x', 'a', 'b'],
      })
    )
    await vi.waitFor(() =>
      expect(list(qc)?.map(i => i.id)).toEqual(['x', 'a', 'b'])
    )
  })

  it('applies batches that arrive together in their order (A4)', async () => {
    const qc = makeQueryClient()
    qc.setQueryData(LIST, [])
    await mount(qc)
    // The baseline waits on the cache (facets, in-flight fetches);
    // the deltas behind it must not be written first.
    await act(async () => {
      emit(EVENT, {
        ...baseline([makeIssue({ id: 'a', title: 'one' })]),
        facets: facetsOf([makeIssue({ id: 'a' })]),
      })
      emit(EVENT, delta(2, { upserts: [makeIssue({ id: 'a', title: 'two' })] }))
      emit(
        EVENT,
        delta(3, { upserts: [makeIssue({ id: 'a', title: 'three' })] })
      )
      await Promise.resolve()
    })
    await vi.waitFor(() =>
      expect(list(qc)?.map(i => i.title)).toEqual(['three'])
    )
  })

  it('ignores replays, older sessions and other workspaces, in any order', async () => {
    const qc = makeQueryClient()
    qc.setQueryData(LIST, [makeIssue({ id: 'a' })])
    await mount(qc)
    await send(baseline([makeIssue({ id: 'a' })], 1))
    await send(delta(2, { upserts: [makeIssue({ id: 'a', title: 'two' })] }))

    // Replay of revision 2 with other content, an old session and
    // another workspace: none of them may win.
    await send(delta(2, { upserts: [makeIssue({ id: 'a', title: 'replay' })] }))
    await send(
      delta(5, {
        session: SESSION - 1,
        upserts: [makeIssue({ id: 'a', title: 'old' })],
      })
    )
    await send(
      baseline([makeIssue({ id: 'a', title: 'older' })], 9, SESSION - 1)
    )
    await send(
      delta(3, {
        repoPath: '/other',
        upserts: [makeIssue({ id: 'a', title: 'x' })],
      })
    )
    expect(list(qc)?.[0]?.title).toBe('two')
    expect(commands.watcherResync).not.toHaveBeenCalled()
  })

  it('asks for one resync on a gap and applies the baseline that follows', async () => {
    const qc = makeQueryClient()
    qc.setQueryData(LIST, [makeIssue({ id: 'a' })])
    await mount(qc)
    await send(baseline([makeIssue({ id: 'a' })], 1))

    let finish: (sent: boolean) => void = () => undefined
    vi.mocked(commands.watcherResync).mockImplementationOnce(
      () => new Promise<boolean>(r => (finish = r))
    )
    await send(delta(3, { upserts: [makeIssue({ id: 'a', title: 'three' })] }))
    await send(delta(4, { upserts: [makeIssue({ id: 'a', title: 'four' })] }))
    expect(commands.watcherResync).toHaveBeenCalledOnce()
    expect(commands.watcherResync).toHaveBeenCalledWith(REPO)
    expect(list(qc)?.[0]?.title).toBe('Sample')

    await send(baseline([makeIssue({ id: 'a', title: 'four' })], 4))
    await act(async () => finish(true))
    await vi.waitFor(() => expect(list(qc)?.[0]?.title).toBe('four'))
    await send(delta(5, { upserts: [makeIssue({ id: 'a', title: 'five' })] }))
    expect(list(qc)?.[0]?.title).toBe('five')
  })

  it('treats a delta of a new session as a gap (missed baseline)', async () => {
    const qc = makeQueryClient()
    await mount(qc)
    await send(delta(4))
    expect(commands.watcherResync).toHaveBeenCalledOnce()
  })

  it('does not let an in-flight list fetch undo a delta', async () => {
    const qc = makeQueryClient()
    const old = makeIssue({ id: 'a', status: 'open' })
    const fresh = makeIssue({ id: 'a', status: 'closed' })
    qc.setQueryData(LIST, [old])
    await mount(qc)
    await send(baseline([old]))
    let resolveStale: (issues: IssueRow[]) => void = () => undefined
    void qc
      .fetchQuery({
        queryKey: LIST,
        staleTime: 0,
        queryFn: () => new Promise<IssueRow[]>(r => (resolveStale = r)),
      })
      .catch(() => undefined)

    await send(delta(2, { upserts: [fresh] }))
    expect(list(qc)).toEqual([fresh])
    await act(async () => {
      resolveStale([old])
      await Promise.resolve()
    })
    expect(list(qc)).toEqual([fresh])
    expect(qc.getQueryState(LIST)?.isInvalidated).toBe(true)
  })

  it('does not let an in-flight list fetch overwrite the baseline', async () => {
    const qc = makeQueryClient()
    const stale = makeIssue({ id: 'a', status: 'open' })
    const fresh = makeIssue({ id: 'a', status: 'closed' })
    let resolveStale: (issues: IssueRow[]) => void = () => undefined
    void qc
      .fetchQuery({
        queryKey: LIST,
        queryFn: () => new Promise<IssueRow[]>(r => (resolveStale = r)),
      })
      .catch(() => undefined)
    await mount(qc)

    await send(baseline([fresh]))
    await vi.waitFor(() => expect(list(qc)).toEqual([fresh]))
    await act(async () => {
      resolveStale([stale])
      await Promise.resolve()
    })
    expect(list(qc)).toEqual([fresh])
  })

  it('keeps the Rust facets of each batch, with stable references (E05)', async () => {
    const qc = makeQueryClient()
    const FACETS = ['beads', 'facets', REPO]
    await mount(qc)
    const first = facetsOf([
      makeIssue({ id: 'a', labels: [{ name: 'ui', color: null }] }),
      makeIssue({ id: 'b', assignee: 'ada' }),
    ])
    await send({ ...baseline([makeIssue({ id: 'a' })]), facets: first })
    await vi.waitFor(() => expect(qc.getQueryData(FACETS)).toEqual(first))
    const labels = qc.getQueryData<Facets>(FACETS)?.labels

    // A delta without facets (they did not change) leaves them alone.
    await send(delta(2, { upserts: [makeIssue({ id: 'a', title: 'x' })] }))
    expect(qc.getQueryData<Facets>(FACETS)?.labels).toBe(labels)

    // New assignee counts; the unchanged labels keep their reference.
    const second = facetsOf([
      makeIssue({ id: 'a', labels: [{ name: 'ui', color: null }] }),
      makeIssue({ id: 'b', assignee: 'bob' }),
    ])
    await send({ ...delta(3), facets: second })
    await vi.waitFor(() =>
      expect(qc.getQueryData<Facets>(FACETS)?.assignees[0]?.assignee).toBe(
        'bob'
      )
    )
    expect(qc.getQueryData<Facets>(FACETS)?.labels).toBe(labels)
  })

  it('drops a facets read that was in flight when a batch arrived', async () => {
    const qc = makeQueryClient()
    const FACETS = ['beads', 'facets', REPO]
    await mount(qc)
    const stale = facetsOf([makeIssue({ id: 'a', assignee: 'old' })])
    let finishRead: (f: Facets) => void = () => undefined
    // The cancelled read rejects; catch it at once (no unhandled rejection).
    const read = qc
      .fetchQuery({
        queryKey: FACETS,
        queryFn: () =>
          new Promise<Facets>(resolve => {
            finishRead = resolve
          }),
      })
      .catch(() => undefined)
    const fresh = facetsOf([makeIssue({ id: 'a', assignee: 'new' })])
    await send({ ...baseline([makeIssue({ id: 'a' })]), facets: fresh })
    await vi.waitFor(() => expect(qc.getQueryData(FACETS)).toEqual(fresh))
    finishRead(stale)
    await read
    expect(qc.getQueryData(FACETS)).toEqual(fresh)
  })

  it('records the batch activity in one store update', async () => {
    const qc = makeQueryClient()
    await mount(qc)
    await send(baseline([]))
    await send(
      delta(2, {
        activity: [
          { issueId: 'a', title: 'A', kind: 'created', changes: [] },
          {
            issueId: 'b',
            title: 'B',
            kind: 'updated',
            changes: [{ field: 'status', from: 'open', to: 'closed' }],
          },
        ],
      })
    )
    const feed = useActivityStore.getState().byRepo[REPO] ?? []
    expect(feed.map(e => [e.issueId, e.kind])).toEqual([
      ['b', 'updated'],
      ['a', 'created'],
    ])
  })

  it('bumps the diagnostic counters when exposed', async () => {
    const diag: Record<string, number> = {}
    ;(
      globalThis as { __collierDiag__?: Record<string, number> }
    ).__collierDiag__ = diag
    const qc = makeQueryClient()
    await mount(qc)
    await send(baseline([makeIssue({ id: 'a' })]))
    await send(
      delta(2, {
        upserts: [makeIssue({ id: 'a', title: 'x' }), makeIssue({ id: 'b' })],
        created: ['b'],
        deleted: ['c'],
      })
    )
    await send(delta(3, { repoPath: '/other' }))
    expect(diag).toMatchObject({
      batches: 3,
      dataReset: 1,
      issueCreated: 1,
      issueUpdated: 1,
      issueDeleted: 1,
      droppedRepoMismatch: 1,
    })
  })

  describe('edits in flight (B05)', () => {
    it('holds back the watcher row of an issue being edited and confirms it afterwards', async () => {
      const qc = makeQueryClient()
      const optimistic = makeIssue({ id: 'a', title: 'mine' })
      qc.setQueryData(LIST, [makeIssue({ id: 'a' }), makeIssue({ id: 'b' })])
      await mount(qc)
      await send(baseline(list(qc) ?? []))
      beginWrite(REPO, 'a')
      qc.setQueryData<IssueRow[]>(LIST, prev =>
        prev?.map(i => (i.id === 'a' ? optimistic : i))
      )

      // The watcher read started before the commit: old title.
      await send(
        delta(2, {
          upserts: [
            makeIssue({ id: 'a', title: 'before' }),
            makeIssue({ id: 'b', title: 'other' }),
          ],
        })
      )
      expect(list(qc)?.map(i => i.title)).toEqual(['mine', 'other'])

      expect(endWrite(REPO, 'a', false)).toBe(true)
      vi.mocked(commands.watcherConfirm).mockResolvedValueOnce({
        status: 'ok',
        data: {
          session: SESSION,
          revision: 3,
          issues: [makeIssue({ id: 'a', title: 'mine (bd)' })],
        },
      })
      await act(async () => {
        expect(await confirmIssues(qc, REPO, ['a'])).toBe(true)
      })
      expect(list(qc)?.map(i => i.title)).toEqual(['mine (bd)', 'other'])
    })

    it('holds a confirmation row back while a newer edit runs', async () => {
      const qc = makeQueryClient()
      qc.setQueryData(LIST, [makeIssue({ id: 'a', title: 'second' })])
      await mount(qc)
      await send(baseline(list(qc) ?? []))
      // The first edit settled; a second one started before the
      // confirmation read came back.
      beginWrite(REPO, 'a')
      vi.mocked(commands.watcherConfirm).mockResolvedValueOnce({
        status: 'ok',
        data: {
          session: SESSION,
          revision: 2,
          issues: [makeIssue({ id: 'a', title: 'first' })],
        },
      })
      await act(async () => {
        expect(await confirmIssues(qc, REPO, ['a'])).toBe(true)
      })
      expect(list(qc)?.map(i => i.title)).toEqual(['second'])
      // The second edit's settle asks for its own confirmation.
      expect(endWrite(REPO, 'a', false)).toBe(true)
    })

    it('keeps a deleted issue deleted, also when an edit was running', async () => {
      const qc = makeQueryClient()
      qc.setQueryData(LIST, [makeIssue({ id: 'a' })])
      await mount(qc)
      await send(baseline(list(qc) ?? []))
      beginWrite(REPO, 'a')
      await send(delta(2, { deleted: ['a'] }))
      expect(list(qc)).toEqual([])
      // The edit's settle must not bring it back.
      expect(endWrite(REPO, 'a', true)).toBe(false)
      vi.mocked(commands.watcherConfirm).mockResolvedValueOnce({
        status: 'ok',
        data: {
          session: SESSION,
          revision: 2,
          issues: [makeIssue({ id: 'a' })],
        },
      })
      await act(async () => {
        await confirmIssues(qc, REPO, ['a'])
      })
      expect(list(qc)).toEqual([])
    })

    it('ignores a confirmation older than the last applied batch', async () => {
      const qc = makeQueryClient()
      qc.setQueryData(LIST, [makeIssue({ id: 'a' })])
      await mount(qc)
      await send(baseline(list(qc) ?? []))
      await send(
        delta(2, { upserts: [makeIssue({ id: 'a', title: 'newer' })] })
      )
      vi.mocked(commands.watcherConfirm).mockResolvedValueOnce({
        status: 'ok',
        data: {
          session: SESSION,
          revision: 1,
          issues: [makeIssue({ id: 'a', title: 'old' })],
        },
      })
      await act(async () => {
        await confirmIssues(qc, REPO, ['a'])
      })
      expect(list(qc)?.[0]?.title).toBe('newer')
    })

    it('reports a missing watcher so the caller can refetch', async () => {
      const qc = makeQueryClient()
      await act(async () => {
        expect(await confirmIssues(qc, REPO, ['a'])).toBe(false)
      })
    })
  })

  describe('dependent views (B06)', () => {
    const KEYS = {
      gates: ['beads', 'gates', REPO, false],
      gateList: ['beads', 'list', REPO, { issueType: ['gate'] }],
      filtered: ['beads', 'list', REPO, { status: ['open'] }],
      sync: ['beads', 'sync-status', REPO],
      worktrees: ['beads', 'worktrees', REPO],
      ready: ['beads', 'ready', REPO],
      showA: ['beads', 'show', REPO, 'a'],
      showB: ['beads', 'show', REPO, 'b'],
      commentsA: ['beads', 'comments', REPO, 'a'],
      commentsB: ['beads', 'comments', REPO, 'b'],
      otherRepo: ['beads', 'ready', '/other'],
    }

    async function staleAfter(batch: WatcherBatch): Promise<string[]> {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      const qc = makeQueryClient()
      for (const key of Object.values(KEYS)) qc.setQueryData(key, [])
      qc.setQueryData(LIST, [makeIssue({ id: 'a' }), makeIssue({ id: 'b' })])
      await mount(qc)
      await send(baseline(list(qc) ?? []))
      await act(async () => {
        vi.advanceTimersByTime(DEPENDENT_VIEWS_DELAY_MS + 1)
      })
      // Reset: the baseline marked everything stale.
      for (const key of Object.values(KEYS)) qc.setQueryData(key, [])
      await send(batch)
      await act(async () => {
        vi.advanceTimersByTime(DEPENDENT_VIEWS_DELAY_MS + 1)
      })
      vi.useRealTimers()
      return Object.entries(KEYS)
        .filter(([, key]) => qc.getQueryState(key)?.isInvalidated)
        .map(([name]) => name)
        .sort()
    }

    it('a title change refetches no gate, remote or worktree view', async () => {
      const stale = await staleAfter(
        delta(2, { upserts: [makeIssue({ id: 'a', title: 'renamed' })] })
      )
      expect(stale).toEqual(['filtered', 'ready', 'showA'])
    })

    it('a comment reaches the comment view of that issue', async () => {
      const stale = await staleAfter(
        delta(2, {
          upserts: [makeIssue({ id: 'a', comment_count: 1 })],
          categories: { ...NONE, rows: true, comments: true },
        })
      )
      expect(stale).toContain('commentsA')
      expect(stale).not.toContain('commentsB')
    })

    it('a dependency change refetches every detail', async () => {
      const stale = await staleAfter(
        delta(2, {
          upserts: [makeIssue({ id: 'a', dependency_count: 1 })],
          categories: { ...NONE, rows: true, dependencies: true },
        })
      )
      expect(stale).toEqual(expect.arrayContaining(['ready', 'showA', 'showB']))
      expect(stale).not.toContain('gates')
    })

    it('an unknown store write keeps the broad reload for the workspace only', async () => {
      const stale = await staleAfter(storeBatch(2))
      expect(stale).toEqual(
        [
          'commentsA',
          'commentsB',
          'filtered',
          'gateList',
          'gates',
          'ready',
          'showA',
          'showB',
          'sync',
          'worktrees',
        ].sort()
      )
    })
  })
})
