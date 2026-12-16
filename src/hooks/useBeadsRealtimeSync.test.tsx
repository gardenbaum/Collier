import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query'
import { listen } from '@tauri-apps/api/event'
import { useWorkspaceStore } from '@/store/workspace-store'
import { useActivityStore } from '@/store/activity-store'
import type { Issue } from '@/lib/bindings'

vi.mock('@/lib/logger', () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

import { logger } from '@/lib/logger'
import {
  DEPENDENT_VIEWS_DELAY_MS,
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

function makeIssue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: 'beads-1',
    title: 'Sample',
    status: 'open',
    priority: 'P2',
    issue_type: 'task',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: null,
    closed_at: null,
    description: null,
    owner: null,
    labels: [],
    dependencies: [],
    dependents: [],
    dependency_count: 0,
    dependent_count: 0,
    comment_count: 0,
    parent: null,
    acceptance_criteria: null,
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

describe('useBeadsRealtimeSync', () => {
  it('registers listeners for every watcher event', async () => {
    const qc = makeQueryClient()
    renderWithClient(qc)

    // Let the listen() microtasks resolve
    await act(async () => {
      await Promise.resolve()
    })

    expect(listeners.has('beads-data-reset')).toBe(true)
    expect(listeners.has('beads-issue-created')).toBe(true)
    expect(listeners.has('beads-issue-updated')).toBe(true)
    expect(listeners.has('beads-issue-deleted')).toBe(true)
    expect(listeners.has('beads-store-changed')).toBe(true)
  })

  it('patches only unfiltered lists on beads-issue-updated and refetches filtered lists and the detail', async () => {
    const qc = makeQueryClient()
    const initial = makeIssue({ id: 'beads-1', status: 'open' })
    const updated = makeIssue({ id: 'beads-1', status: 'closed' })
    const openOnly = ['beads', 'list', REPO, { status: ['open'] }]
    qc.setQueryData<Issue[]>(['beads', 'list', REPO, {}], [initial])
    qc.setQueryData<Issue[]>(openOnly, [initial])
    qc.setQueryData<Issue>(['beads', 'show', REPO, 'beads-1'], initial)
    useWorkspaceStore.setState({ repoPath: REPO })

    renderWithClient(qc)
    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      emit('beads-issue-updated', { repo_path: REPO, issue: updated })
    })

    // The unfiltered list takes the payload.
    const listA = qc.getQueryData<Issue[]>(['beads', 'list', REPO, {}])
    expect(listA?.[0]?.status).toBe('closed')

    // A closed issue must not show up as `closed` in an open-only
    // list: the filtered variant and the detail (whose `bd show`
    // payload is richer than the list's) are refetched instead.
    expect(qc.getQueryData<Issue[]>(openOnly)?.[0]?.status).toBe('open')
    expect(
      qc.getQueryData<Issue>(['beads', 'show', REPO, 'beads-1'])?.status
    ).toBe('open')
    await act(async () => {
      await new Promise(resolve =>
        setTimeout(resolve, DEPENDENT_VIEWS_DELAY_MS + 20)
      )
    })
    expect(qc.getQueryState(openOnly)?.isInvalidated).toBe(true)
    expect(
      qc.getQueryState(['beads', 'show', REPO, 'beads-1'])?.isInvalidated
    ).toBe(true)
    expect(qc.getQueryState(['beads', 'list', REPO, {}])?.isInvalidated).toBe(
      false
    )
  })

  it('does not append a created issue to filtered lists', async () => {
    const qc = makeQueryClient()
    const openOnly = ['beads', 'list', REPO, { status: ['open'] }]
    qc.setQueryData<Issue[]>(['beads', 'list', REPO, {}], [])
    qc.setQueryData<Issue[]>(openOnly, [])
    useWorkspaceStore.setState({ repoPath: REPO })

    renderWithClient(qc)
    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      emit('beads-issue-created', {
        repo_path: REPO,
        issue: makeIssue({ id: 'beads-7', status: 'closed' }),
      })
    })

    expect(qc.getQueryData<Issue[]>(['beads', 'list', REPO, {}])).toHaveLength(
      1
    )
    expect(qc.getQueryData<Issue[]>(openOnly)).toHaveLength(0)
  })

  it('inserts a new issue into the list cache on beads-issue-created', async () => {
    const qc = makeQueryClient()
    const existing = makeIssue({ id: 'beads-1', status: 'open' })
    const created = makeIssue({ id: 'beads-2', title: 'Brand new' })
    qc.setQueryData<Issue[]>(['beads', 'list', REPO, {}], [existing])
    useWorkspaceStore.setState({ repoPath: REPO })

    renderWithClient(qc)
    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      emit('beads-issue-created', { repo_path: REPO, issue: created })
    })

    const list = qc.getQueryData<Issue[]>(['beads', 'list', REPO, {}])
    expect(list?.length).toBe(2)
    expect(list?.find(i => i.id === 'beads-2')?.title).toBe('Brand new')
  })

  it('removes the issue from list cache + show cache on beads-issue-deleted', async () => {
    const qc = makeQueryClient()
    const a = makeIssue({ id: 'beads-1' })
    const b = makeIssue({ id: 'beads-2' })
    qc.setQueryData<Issue[]>(['beads', 'list', REPO, {}], [a, b])
    qc.setQueryData<Issue>(['beads', 'show', REPO, 'beads-1'], a)
    qc.setQueryData<Issue>(['beads', 'show', REPO, 'beads-2'], b)
    useWorkspaceStore.setState({ repoPath: REPO })

    renderWithClient(qc)
    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      emit('beads-issue-deleted', { repo_path: REPO, issue_id: 'beads-1' })
    })

    const list = qc.getQueryData<Issue[]>(['beads', 'list', REPO, {}])
    expect(list?.map(i => i.id)).toEqual(['beads-2'])
    expect(
      qc.getQueryData<Issue>(['beads', 'show', REPO, 'beads-1'])
    ).toBeUndefined()
    // beads-2's show cache must remain untouched
    expect(qc.getQueryData<Issue>(['beads', 'show', REPO, 'beads-2'])?.id).toBe(
      'beads-2'
    )
  })

  it('does NOT touch caches for events from a different repo', async () => {
    const qc = makeQueryClient()
    const issue = makeIssue({ id: 'beads-1', status: 'open' })
    const otherIssue = makeIssue({ id: 'beads-1', status: 'closed' })
    qc.setQueryData<Issue[]>(['beads', 'list', REPO, {}], [issue])
    qc.setQueryData<Issue>(['beads', 'show', REPO, 'beads-1'], issue)
    useWorkspaceStore.setState({ repoPath: REPO })

    renderWithClient(qc)
    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      emit('beads-issue-updated', {
        repo_path: '/tmp/other-workspace',
        issue: otherIssue,
      })
    })

    // The active repo's caches must remain unchanged.
    const list = qc.getQueryData<Issue[]>(['beads', 'list', REPO, {}])
    expect(list?.[0]?.status).toBe('open')
    const show = qc.getQueryData<Issue>(['beads', 'show', REPO, 'beads-1'])
    expect(show?.status).toBe('open')
  })

  it('does NOT touch caches for deleted events from a different repo', async () => {
    const qc = makeQueryClient()
    const issue = makeIssue({ id: 'beads-1' })
    qc.setQueryData<Issue[]>(['beads', 'list', REPO, {}], [issue])
    qc.setQueryData<Issue>(['beads', 'show', REPO, 'beads-1'], issue)
    useWorkspaceStore.setState({ repoPath: REPO })

    renderWithClient(qc)
    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      emit('beads-issue-deleted', {
        repo_path: '/tmp/other-workspace',
        issue_id: 'beads-1',
      })
    })

    const list = qc.getQueryData<Issue[]>(['beads', 'list', REPO, {}])
    expect(list?.length).toBe(1)
    expect(qc.getQueryData<Issue>(['beads', 'show', REPO, 'beads-1'])?.id).toBe(
      'beads-1'
    )
  })

  it('writes the baseline from beads-data-reset into unfiltered list caches', async () => {
    const qc = makeQueryClient()
    const unfilteredKey = ['beads', 'list', REPO, {}]
    const filteredKey = ['beads', 'list', REPO, { status: ['open'] }]
    const showKey = ['beads', 'show', REPO, 'beads-1']
    const stale = makeIssue({ id: 'beads-1', status: 'open' })
    const fresh = makeIssue({ id: 'beads-1', status: 'closed' })
    qc.setQueryData<Issue[]>(unfilteredKey, [stale])
    qc.setQueryData<Issue[]>(filteredKey, [stale])
    qc.setQueryData<Issue>(showKey, stale)
    useWorkspaceStore.setState({ repoPath: REPO })

    renderWithClient(qc)
    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      emit('beads-data-reset', { repo_path: REPO, issues: [fresh] })
    })

    await vi.waitFor(() => {
      expect(qc.getQueryData<Issue[]>(unfilteredKey)).toEqual([fresh])
    })
    // Filter membership and detail-only fields can't be derived from
    // the list read, so those caches refetch instead.
    expect(qc.getQueryState(filteredKey)?.isInvalidated).toBe(true)
    expect(qc.getQueryState(showKey)?.isInvalidated).toBe(true)
  })

  it('does not let an in-flight list fetch overwrite the baseline', async () => {
    // The fetch read before the baseline; if its result landed after
    // the baseline, the watcher's next diff would miss the change in
    // between for good.
    const qc = makeQueryClient()
    const key = ['beads', 'list', REPO, {}]
    const stale = makeIssue({ id: 'beads-1', status: 'open' })
    const fresh = makeIssue({ id: 'beads-1', status: 'closed' })
    let resolveStale: (issues: Issue[]) => void = () => undefined
    void qc
      .fetchQuery({
        queryKey: key,
        queryFn: () =>
          new Promise<Issue[]>(resolve => {
            resolveStale = resolve
          }),
      })
      .catch(() => undefined)
    useWorkspaceStore.setState({ repoPath: REPO })

    renderWithClient(qc)
    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      emit('beads-data-reset', { repo_path: REPO, issues: [fresh] })
    })
    await vi.waitFor(() => {
      expect(qc.getQueryData<Issue[]>(key)).toEqual([fresh])
    })

    await act(async () => {
      resolveStale([stale])
      await Promise.resolve()
    })
    expect(qc.getQueryData<Issue[]>(key)).toEqual([fresh])
  })

  it.each([
    ['beads-issue-updated', 'updated'],
    ['beads-issue-deleted', 'deleted'],
  ])(
    'does not let an in-flight list fetch undo a %s patch',
    async (eventName, kind) => {
      // The fetch read before the change; landing after the patch it
      // would put the old row back until the next watcher event.
      const qc = makeQueryClient()
      const key = ['beads', 'list', REPO, {}]
      const old = makeIssue({ id: 'beads-1', status: 'open' })
      const fresh = makeIssue({ id: 'beads-1', status: 'closed' })
      qc.setQueryData(key, [old])
      let resolveStale: (issues: Issue[]) => void = () => undefined
      void qc
        .fetchQuery({
          queryKey: key,
          staleTime: 0,
          queryFn: () =>
            new Promise<Issue[]>(resolve => {
              resolveStale = resolve
            }),
        })
        .catch(() => undefined)
      useWorkspaceStore.setState({ repoPath: REPO })

      renderWithClient(qc)
      await act(async () => {
        await Promise.resolve()
      })

      await act(async () => {
        emit(
          eventName,
          kind === 'updated'
            ? { repo_path: REPO, issue: fresh }
            : { repo_path: REPO, issue_id: 'beads-1' }
        )
      })
      const expected = kind === 'updated' ? [fresh] : []
      expect(qc.getQueryData<Issue[]>(key)).toEqual(expected)

      await act(async () => {
        resolveStale([old])
        await Promise.resolve()
      })
      expect(qc.getQueryData<Issue[]>(key)).toEqual(expected)
      expect(qc.getQueryState(key)?.isInvalidated).toBe(true)
    }
  )

  it('ignores beads-data-reset for a different repo', async () => {
    const qc = makeQueryClient()
    const key = ['beads', 'list', REPO, {}]
    const mine = makeIssue({ id: 'beads-1', status: 'open' })
    qc.setQueryData<Issue[]>(key, [mine])
    useWorkspaceStore.setState({ repoPath: REPO })

    renderWithClient(qc)
    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      emit('beads-data-reset', {
        repo_path: '/tmp/other-workspace',
        issues: [makeIssue({ id: 'other-1' })],
      })
    })

    expect(qc.getQueryData<Issue[]>(key)).toEqual([mine])
  })

  it('cancels every listener on unmount', async () => {
    const qc = makeQueryClient()
    const { unmount } = renderWithClient(qc)

    await act(async () => {
      await Promise.resolve()
    })

    expect(listeners.size).toBe(5)
    expect(unlistenFns.size).toBe(5)

    unmount()

    // All listeners torn down.
    expect(listeners.size).toBe(0)
    expect(unlistenFns.size).toBe(0)
  })

  it('patches a list query with an empty array (does not delete the key)', async () => {
    // Defensive: an empty list cache must stay present after a
    // patch (setQueriesData with an undefined prev returns
    // undefined and leaves the existing data alone). This
    // matches the optimistic mutation's behavior in
    // `InlineIssueEdit.onSuccess`.
    const qc = makeQueryClient()
    const initial = makeIssue({ id: 'beads-1', status: 'open' })
    const updated = makeIssue({ id: 'beads-1', status: 'closed' })
    qc.setQueryData<Issue[]>(['beads', 'list', REPO, {}], [])
    useWorkspaceStore.setState({ repoPath: REPO })

    renderWithClient(qc)
    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      emit('beads-issue-updated', { repo_path: REPO, issue: updated })
    })

    // The patch should INSERT the row into the (previously
    // empty) list cache — setQueriesData runs even when the
    // existing array is empty, because the `map` short-circuits
    // to `prev` only when `prev` is undefined.
    const list = qc.getQueryData<Issue[]>(['beads', 'list', REPO, {}])
    expect(list?.length).toBe(1)
    expect(list?.[0]?.status).toBe('closed')
    // Silence unused-var lint on the initial fixture.
    expect(initial.id).toBe('beads-1')
  })

  it('no-ops when there is no active workspace', async () => {
    const qc = makeQueryClient()
    // Initial cache state: status = 'open'.
    qc.setQueryData<Issue[]>(
      ['beads', 'list', REPO, {}],
      [makeIssue({ id: 'beads-1', status: 'open' })]
    )
    useWorkspaceStore.setState({ repoPath: null })

    renderWithClient(qc)
    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      // Emit an updated payload whose repo_path points at REPO
      // but the workspace store says there's no active
      // workspace. The filter MUST drop the event.
      emit('beads-issue-updated', {
        repo_path: REPO,
        issue: makeIssue({ id: 'beads-1', status: 'closed' }),
      })
    })

    // Cache unchanged: still 'open'.
    const list = qc.getQueryData<Issue[]>(['beads', 'list', REPO, {}])
    expect(list?.[0]?.status).toBe('open')
  })

  it('logs an error when listen() rejects for one of the targeted events', async () => {
    // Override the listen mock so one event throws on registration.
    // The setupListener wrapper must catch the rejection and emit a
    // logger.error line — otherwise the rejection becomes an
    // unhandled promise rejection that crashes the consumer's app.
    mockedListen.mockImplementation(
      (eventName: string, handler: ListenerCallback) => {
        if (eventName === 'beads-data-reset') {
          return Promise.reject(new Error('listener init failed'))
        }
        listeners.set(eventName, handler)
        const unlisten: Unlisten = () => {
          listeners.delete(eventName)
          unlistenFns.delete(unlisten)
        }
        unlistenFns.add(unlisten)
        return Promise.resolve(unlisten)
      }
    )

    const qc = makeQueryClient()
    renderWithClient(qc)

    // Let the listen() rejection microtask resolve before we assert.
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    // The catch block in setupListener must have logged the failure
    // tagged with the event name so the failure is traceable back to
    // the targeted listener it belongs to.
    expect(logger.error).toHaveBeenCalledWith(
      'Failed to setup beads-data-reset listener',
      expect.objectContaining({ error: expect.any(Error) })
    )
  })

  it('bumps the diag counter when __collierDiag__ is exposed', async () => {
    // Expose the diag surface (production code skips when undefined).
    // The diag counters are read by the E2E suite to attribute lost
    // events to the layer that dropped them; the bump helper is the
    // only place that writes to it.
    ;(
      globalThis as { __collierDiag__?: Record<string, number> }
    ).__collierDiag__ = {}

    const qc = makeQueryClient()
    useWorkspaceStore.setState({ repoPath: REPO })
    renderWithClient(qc)
    await act(async () => {
      await Promise.resolve()
    })

    // Trigger a reset event with a mismatched repo_path so we
    // exercise both bump('dataReset') AND bump('droppedRepoMismatch')
    // — the two bump sites inside the data-reset handler.
    await act(async () => {
      emit('beads-data-reset', {
        repo_path: '/tmp/other-workspace',
        issues: [],
      })
    })

    const diag = (globalThis as { __collierDiag__?: Record<string, number> })
      .__collierDiag__
    expect(diag?.dataReset).toBe(1)
    expect(diag?.droppedRepoMismatch).toBe(1)

    // Cleanup so the next test starts from a clean diag surface.
    delete (globalThis as { __collierDiag__?: Record<string, number> })
      .__collierDiag__
  })

  it('does NOT touch caches for created events from a different repo', async () => {
    // Sibling to the updated/deleted mismatch tests already in this
    // file — beads-issue-created has the same repo_path filter, and
    // the create branch must drop the event the same way the update
    // and delete branches do.
    const qc = makeQueryClient()
    const existing = makeIssue({ id: 'beads-1' })
    const created = makeIssue({ id: 'beads-2', title: 'New issue' })
    qc.setQueryData<Issue[]>(['beads', 'list', REPO, {}], [existing])
    useWorkspaceStore.setState({ repoPath: REPO })

    renderWithClient(qc)
    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      emit('beads-issue-created', {
        repo_path: '/tmp/other-workspace',
        issue: created,
      })
    })

    // The active repo's caches must remain unchanged — beads-2 must
    // not be inserted into the list and the show cache for beads-2
    // must not be populated.
    const list = qc.getQueryData<Issue[]>(['beads', 'list', REPO, {}])
    expect(list?.map(i => i.id)).toEqual(['beads-1'])
    expect(
      qc.getQueryData<Issue>(['beads', 'show', REPO, 'beads-2'])
    ).toBeUndefined()
  })

  it('short-circuits patchIssueIntoLists when setQueriesData finds a matching query with undefined data', async () => {
    // On app boot the Rust watcher can fire `beads-issue-created`
    // or `beads-issue-updated` BEFORE the first `useIssueList`
    // fetch resolves — the cache entry exists (registered by the
    // hook the moment it mounts) but its data is still undefined.
    // `setQueriesData`'s updater receives that undefined `prev`
    // and the L80 `if (!prev) return prev` guard must fire so the
    // boot path stays silent instead of throwing or, worse,
    // collapsing the existing list cache to undefined on a future
    // refactor that drops the guard. This test exercises the
    // guard directly: seed the cache with a query entry that
    // matches the realtime-sync prefix but holds no data yet,
    // fire an updated event from the active repo, and assert
    // the entry is still present with data still undefined.
    const qc = makeQueryClient()
    // Build an empty query entry in the cache so setQueriesData's
    // findAll picks it up but the updater receives prev === undefined.
    // A bare `setQueryData(key, undefined)` would be a no-op
    // (TanStack Query treats undefined data as "delete"), so we
    // have to reach into the cache directly.
    qc.getQueryCache().build(qc, {
      queryKey: ['beads', 'list', REPO, {}],
    })
    // Belt-and-braces: confirm the entry registered with
    // undefined data — otherwise the assertions below would
    // silently exercise a different branch.
    expect(
      qc.getQueryData<Issue[]>(['beads', 'list', REPO, {}])
    ).toBeUndefined()
    useWorkspaceStore.setState({ repoPath: REPO })

    renderWithClient(qc)
    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      emit('beads-issue-updated', {
        repo_path: REPO,
        issue: makeIssue({ id: 'beads-1', status: 'closed' }),
      })
    })

    // The list cache entry is still in the cache (no error
    // thrown) and its data is still undefined — the L80 guard
    // short-circuited and returned prev (undefined) unchanged
    // rather than letting TanStack Query's setData see an
    // undefined result and silently delete the entry on a
    // refactor that drops the guard.
    expect(
      qc.getQueryData<Issue[]>(['beads', 'list', REPO, {}])
    ).toBeUndefined()
    expect(
      qc.getQueryCache().find({ queryKey: ['beads', 'list', REPO, {}] })
    ).toBeDefined()
    // The detail cache is never written from the list payload.
    expect(
      qc.getQueryData<Issue>(['beads', 'show', REPO, 'beads-1'])
    ).toBeUndefined()
  })

  it('short-circuits removeIssueFromCaches when setQueriesData finds a matching query with undefined data', async () => {
    // Same boot-race as the created/updated path above, but for
    // `beads-issue-deleted`: the watcher can fire a delete event
    // before the first `useIssueList` fetch resolves. The cache
    // entry exists with undefined data; setQueriesData's updater
    // receives prev === undefined; the L105 ternary's `prev ?`
    // picks the false branch (returns prev unchanged). The
    // `removeQueries` call at L107 still runs against the show
    // cache (unrelated to L105), so we assert the show cache
    // is dropped but the list cache stays at undefined.
    const qc = makeQueryClient()
    qc.getQueryCache().build(qc, {
      queryKey: ['beads', 'list', REPO],
    })
    // Pre-seed a show cache for the issue that will be "deleted"
    // so we can verify the L107 removeQueries call still fires
    // (it's not the branch under test, but it's the only proof
    // the delete handler ran end-to-end).
    qc.setQueryData<Issue>(
      ['beads', 'show', REPO, 'beads-1'],
      makeIssue({ id: 'beads-1' })
    )
    expect(qc.getQueryData<Issue[]>(['beads', 'list', REPO])).toBeUndefined()
    useWorkspaceStore.setState({ repoPath: REPO })

    renderWithClient(qc)
    await act(async () => {
      await Promise.resolve()
    })

    await act(async () => {
      emit('beads-issue-deleted', {
        repo_path: REPO,
        issue_id: 'beads-1',
      })
    })

    // The list cache entry stays at undefined — L105's false
    // branch returned prev (undefined) unchanged instead of
    // letting a refactor that drops the guard write
    // `undefined` into the cache (which TanStack Query treats
    // as a delete signal).
    expect(qc.getQueryData<Issue[]>(['beads', 'list', REPO])).toBeUndefined()
    expect(
      qc.getQueryCache().find({ queryKey: ['beads', 'list', REPO] })
    ).toBeDefined()
    // The show cache removal at L107 still ran — the entry we
    // pre-seeded above is gone. This is the proof the delete
    // handler executed end-to-end and didn't bail before L107.
    expect(
      qc.getQueryData<Issue>(['beads', 'show', REPO, 'beads-1'])
    ).toBeUndefined()
  })

  it('discards a listener that resolves after the hook unmounts', async () => {
    // Race: listen() is asynchronous, so it can resolve after the
    // effect's cleanup has already flipped `isMounted = false`.
    // The setupListener wrapper must detect that and call unlisten()
    // immediately instead of pushing a now-stale listener into
    // unlistenFns (the cleanup loop would otherwise try to double-
    // unlisten it on the next unmount).
    let resolveListen: (() => void) | null = null
    const lateUnlisten = vi.fn() as unknown as Unlisten
    mockedListen.mockImplementation(
      (eventName: string, handler: ListenerCallback) => {
        listeners.set(eventName, handler)
        // Park the resolution so we control when listen() "completes".
        // Note: production code is responsible for either calling
        // unlisten() (discard branch) or pushing it into unlistenFns
        // (live branch) AFTER the await — the mock does neither.
        return new Promise<Unlisten>(resolve => {
          resolveListen = () => resolve(lateUnlisten)
        })
      }
    )

    const qc = makeQueryClient()
    const { unmount } = renderWithClient(qc)

    // Unmount while every listen() promise is still pending — this
    // flips isMounted to false inside the effect.
    unmount()

    // Now resolve the parked listen() promises. Each one will see
    // isMounted=false and call unlisten() immediately rather than
    // pushing the listener into unlistenFns.
    await act(async () => {
      if (resolveListen) resolveListen()
      await Promise.resolve()
      await Promise.resolve()
    })

    // The late unlisten must have been discarded exactly once.
    expect(lateUnlisten).toHaveBeenCalledTimes(1)
    // And the unlistenFns set must be empty — every parked promise
    // got the discard branch, none went into the cleanup loop.
    expect(unlistenFns.size).toBe(0)
  })

  describe('dependent views (Collier-7yt)', () => {
    const OTHER = '/tmp/other-workspace'
    const dependentKeys = [
      ['beads', 'list', REPO, { status: ['open'] }],
      ['beads', 'gates', REPO, true],
      ['beads', 'graph', REPO],
      ['beads', 'ready', REPO],
      ['beads', 'blocked', REPO],
      ['beads', 'depList', REPO, 'beads-1'],
      ['beads', 'depTree', REPO, 'beads-1'],
      ['beads', 'labels', REPO],
      ['beads', 'search', REPO, 'login', 'search'],
      ['beads', 'swarms', REPO, 'status', 'beads-9'],
      ['beads', 'sync-status', REPO],
      ['beads', 'comments', REPO, 'beads-1'],
      ['beads', 'history', REPO, 'beads-1'],
    ]
    const patchedKeys = [['beads', 'list', REPO, {}]]
    const otherRepoKey = ['beads', 'graph', OTHER]

    function seed(qc: QueryClient): void {
      for (const key of [...dependentKeys, ...patchedKeys, otherRepoKey]) {
        qc.setQueryData(key, [])
      }
    }

    async function attach(qc: QueryClient) {
      vi.useFakeTimers({ toFake: ['setTimeout'] })
      useWorkspaceStore.setState({ repoPath: REPO })
      const gatesFn = vi.fn(() => Promise.resolve([]))
      const view = renderHook(
        () => {
          useBeadsRealtimeSync()
          useQuery({
            queryKey: ['beads', 'gates', REPO, false],
            queryFn: gatesFn,
          })
        },
        {
          wrapper: ({ children }) => (
            <QueryClientProvider client={qc}>{children}</QueryClientProvider>
          ),
        }
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      return { gatesFn, unmount: view.unmount }
    }

    async function elapse(ms: number): Promise<void> {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms)
      })
    }

    afterEach(() => {
      vi.useRealTimers()
    })

    it.each([
      ['beads-issue-created', { repo_path: REPO, issue: makeIssue() }],
      ['beads-issue-updated', { repo_path: REPO, issue: makeIssue() }],
      ['beads-issue-deleted', { repo_path: REPO, issue_id: 'beads-1' }],
      ['beads-store-changed', { repo_path: REPO }],
      ['beads-data-reset', { repo_path: REPO, issues: [makeIssue()] }],
    ])(
      'invalidates the dependent views of the workspace on %s',
      async (eventName, payload) => {
        const qc = makeQueryClient()
        seed(qc)
        await attach(qc)

        await act(async () => {
          emit(eventName, payload)
        })
        await elapse(DEPENDENT_VIEWS_DELAY_MS)

        for (const key of dependentKeys) {
          expect(qc.getQueryState(key)?.isInvalidated, String(key)).toBe(true)
        }
        expect(qc.getQueryState(otherRepoKey)?.isInvalidated).toBe(false)
      }
    )

    it('refetches a mounted view once per burst of watcher events', async () => {
      const qc = makeQueryClient()
      const { gatesFn } = await attach(qc)
      expect(gatesFn).toHaveBeenCalledTimes(1)

      await act(async () => {
        for (const id of ['beads-1', 'beads-2', 'beads-3']) {
          emit('beads-issue-updated', {
            repo_path: REPO,
            issue: makeIssue({ id }),
          })
        }
        emit('beads-issue-created', {
          repo_path: REPO,
          issue: makeIssue({ id: 'beads-4', issue_type: 'gate' }),
        })
      })
      await elapse(DEPENDENT_VIEWS_DELAY_MS - 1)
      expect(gatesFn).toHaveBeenCalledTimes(1)

      await elapse(1)
      expect(gatesFn).toHaveBeenCalledTimes(2)

      // The next burst schedules a fresh refetch.
      await act(async () => {
        emit('beads-issue-deleted', { repo_path: REPO, issue_id: 'beads-4' })
      })
      await elapse(DEPENDENT_VIEWS_DELAY_MS)
      expect(gatesFn).toHaveBeenCalledTimes(3)
    })

    it('refetches the detail of the changed issue only', async () => {
      const qc = makeQueryClient()
      qc.setQueryData(['beads', 'show', REPO, 'beads-1'], makeIssue())
      qc.setQueryData(
        ['beads', 'show', REPO, 'beads-2'],
        makeIssue({ id: 'beads-2' })
      )
      await attach(qc)

      await act(async () => {
        emit('beads-issue-updated', { repo_path: REPO, issue: makeIssue() })
      })
      await elapse(DEPENDENT_VIEWS_DELAY_MS)

      expect(
        qc.getQueryState(['beads', 'show', REPO, 'beads-1'])?.isInvalidated
      ).toBe(true)
      expect(
        qc.getQueryState(['beads', 'show', REPO, 'beads-2'])?.isInvalidated
      ).toBe(false)
    })

    it('leaves the patched unfiltered list alone', async () => {
      const qc = makeQueryClient()
      seed(qc)
      await attach(qc)

      await act(async () => {
        emit('beads-issue-updated', { repo_path: REPO, issue: makeIssue() })
      })
      await elapse(DEPENDENT_VIEWS_DELAY_MS)

      for (const key of patchedKeys) {
        expect(qc.getQueryState(key)?.isInvalidated, String(key)).toBe(false)
      }
    })

    it('ignores events from another workspace', async () => {
      const qc = makeQueryClient()
      seed(qc)
      await attach(qc)

      await act(async () => {
        emit('beads-issue-updated', { repo_path: OTHER, issue: makeIssue() })
        emit('beads-store-changed', { repo_path: OTHER })
      })
      await elapse(DEPENDENT_VIEWS_DELAY_MS)

      expect(qc.getQueryState(otherRepoKey)?.isInvalidated).toBe(false)
      expect(qc.getQueryState(['beads', 'graph', REPO])?.isInvalidated).toBe(
        false
      )
    })

    it('drops a pending invalidation when the hook unmounts', async () => {
      const qc = makeQueryClient()
      seed(qc)
      const { unmount } = await attach(qc)

      await act(async () => {
        emit('beads-issue-updated', { repo_path: REPO, issue: makeIssue() })
      })
      unmount()
      await elapse(DEPENDENT_VIEWS_DELAY_MS)

      expect(qc.getQueryState(['beads', 'graph', REPO])?.isInvalidated).toBe(
        false
      )
    })
  })

  describe('activity feed', () => {
    beforeEach(() => {
      useActivityStore.setState({ byRepo: {} })
      useWorkspaceStore.setState({ repoPath: REPO })
    })

    async function mount(qc: QueryClient) {
      renderWithClient(qc)
      await act(async () => {
        await Promise.resolve()
      })
    }

    it('diffs an update against the watcher baseline, not the optimistic cache', async () => {
      const qc = makeQueryClient()
      const before = makeIssue({ id: 'beads-1', status: 'open' })
      const after = makeIssue({ id: 'beads-1', status: 'closed' })
      await mount(qc)
      await act(async () => {
        emit('beads-data-reset', { repo_path: REPO, issues: [before] })
      })
      // Collier's own optimistic update already wrote the new status.
      qc.setQueryData<Issue[]>(['beads', 'list', REPO, {}], [after])
      await act(async () => {
        emit('beads-issue-updated', { repo_path: REPO, issue: after })
      })

      const feed = useActivityStore.getState().byRepo[REPO] ?? []
      expect(feed).toHaveLength(1)
      expect(feed[0]).toMatchObject({
        issueId: 'beads-1',
        kind: 'updated',
        changes: [{ field: 'status', from: 'open', to: 'closed' }],
      })
    })

    it('records creations and deletions with the last known title', async () => {
      const qc = makeQueryClient()
      await mount(qc)
      await act(async () => {
        emit('beads-data-reset', { repo_path: REPO, issues: [] })
        emit('beads-issue-created', {
          repo_path: REPO,
          issue: makeIssue({ id: 'beads-2', title: 'New one' }),
        })
        emit('beads-issue-deleted', { repo_path: REPO, issue_id: 'beads-2' })
      })

      const feed = useActivityStore.getState().byRepo[REPO] ?? []
      expect(feed.map(entry => [entry.kind, entry.title])).toEqual([
        ['deleted', 'New one'],
        ['created', 'New one'],
      ])
    })

    it('ignores a re-sent unchanged issue and events from other repos', async () => {
      const qc = makeQueryClient()
      const issue = makeIssue({ id: 'beads-1' })
      await mount(qc)
      await act(async () => {
        emit('beads-data-reset', { repo_path: REPO, issues: [issue] })
        emit('beads-issue-updated', { repo_path: REPO, issue })
        emit('beads-issue-updated', {
          repo_path: '/other',
          issue: makeIssue({ id: 'beads-1', status: 'closed' }),
        })
      })

      expect(useActivityStore.getState().byRepo[REPO]).toBeUndefined()
      expect(useActivityStore.getState().byRepo['/other']).toBeUndefined()
    })
  })
})
