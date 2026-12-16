/**
 * Tests for useIssueFieldUpdate — the shared optimistic-update
 * mutation hook for `commands.bdUpdate`.
 *
 * Contract:
 *   - mutationFn: forwards `buildInput(value)` as the third
 *     arg of `commands.bdUpdate(cwd, issueId, input)`; throws
 *     `result.error` on non-ok.
 *   - onMutate: cancels every `['beads', 'list', cwd]` variant
 *     + the `['beads', 'show', cwd, issueId]` slot, snapshots
 *     this issue's row in them, and applies
 *     `applyToIssue(issue, value)` across both. Returns
 *     `{ patched }` (per slot: row before and after) so onError
 *     can revert.
 *   - onError: puts back this issue's row where the optimistic
 *     row is still cached (other rows untouched), calls
 *     `logger.error(errorLogMessage, ...)`, and toasts
 *     `formatError(err, errorFallback)`.
 *   - onSuccess: sets the freshly-returned issue into both
 *     slots.
 *   - Cache miss on the show slot (drawer never mounted) is
 *     handled without crashing onMutate.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { useIssueFieldUpdate } from './useIssueFieldUpdate'
import { deferRow, resetWritesForTests } from '@/lib/issue-revisions'
import type { Issue } from '@/lib/bindings'

const { mockBdUpdate, mockWatcherConfirm } = vi.hoisted(() => ({
  mockBdUpdate: vi.fn(),
  mockWatcherConfirm: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    bdUpdate: mockBdUpdate,
    watcherConfirm: mockWatcherConfirm,
  },
}))

beforeEach(() => {
  resetWritesForTests()
  // No watcher by default: confirmations fall back to a refetch.
  mockWatcherConfirm.mockResolvedValue({ status: 'error', error: 'none' })
})

const { mockLogger } = vi.hoisted(() => ({
  mockLogger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('@/lib/logger', () => ({
  logger: mockLogger,
}))

const { mockToast } = vi.hoisted(() => ({
  mockToast: {
    info: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
}))

vi.mock('sonner', () => ({
  toast: mockToast,
}))

function makeIssue(id: string, overrides: Partial<Issue> = {}): Issue {
  return {
    id,
    title: `Issue ${id}`,
    status: 'open',
    priority: 'P2',
    issue_type: 'task',
    created_at: '2026-07-04T00:00:00Z',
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

function makeWrapper() {
  // ponytail: do NOT set `gcTime: 0` — the test seeds the
  // cache via `client.setQueryData(...)` without an active
  // observer, and `gcTime: 0` would GC the entry before our
  // `waitFor` assertions read it back. The default `gcTime`
  // (5 min) keeps the entry alive for the test's duration.
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  })
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
  return { Wrapper, client }
}

// ponytail: keep the buildInput/applyToIssue pair trivial for
// the contract tests so the test reads as the hook, not the
// caller. The InlineIssueEdit / InlineDescriptionEdit suites
// pin the per-field shape.
const descriptionBuildInput = (value: string | null) => ({ description: value })
const descriptionApplyToIssue = (
  issue: Issue,
  value: string | null
): Issue => ({
  ...issue,
  description: value,
})

describe('useIssueFieldUpdate — mutationFn', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('forwards buildInput(value) to commands.bdUpdate(cwd, issueId, input)', async () => {
    const updated = makeIssue('task-1', { description: 'new' })
    mockBdUpdate.mockResolvedValue({ status: 'ok', data: updated })
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () =>
        useIssueFieldUpdate({
          cwd: '/fake',
          issueId: 'task-1',
          buildInput: descriptionBuildInput,
          applyToIssue: descriptionApplyToIssue,
        }),
      { wrapper: Wrapper }
    )

    await act(async () => {
      await result.current.mutateAsync('new')
    })

    expect(mockBdUpdate).toHaveBeenCalledTimes(1)
    expect(mockBdUpdate).toHaveBeenCalledWith('/fake', 'task-1', {
      description: 'new',
    })
  })

  it('throws result.error when the IPC call returns a non-ok status', async () => {
    const err = { type: 'NonZeroExit', stderr: 'boom' }
    mockBdUpdate.mockResolvedValue({ status: 'error', error: err })
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () =>
        useIssueFieldUpdate({
          cwd: '/fake',
          issueId: 'task-1',
          buildInput: descriptionBuildInput,
          applyToIssue: descriptionApplyToIssue,
        }),
      { wrapper: Wrapper }
    )

    await act(async () => {
      await expect(result.current.mutateAsync('new')).rejects.toEqual(err)
    })

    await waitFor(() => {
      expect(result.current.isError).toBe(true)
    })
    expect(result.current.error).toEqual(err)
  })
})

describe('useIssueFieldUpdate — onMutate optimistic patch', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('patches every cached list variant AND the show slot with applyToIssue', async () => {
    // ponytail: a "list variant" is a single list cache slot
    // keyed by `['beads', 'list', cwd, filters]`. Real views
    // (IssueListView, EpicView) seed multiple variants when
    // the user has toggled sidebar filters; the hook must
    // patch every variant, not just the bare 3-segment key.
    const issueA = makeIssue('task-1')
    const issueB = makeIssue('task-2', { owner: 'alice' })

    const { Wrapper, client } = makeWrapper()
    client.setQueryData(
      ['beads', 'list', '/fake', { status: 'open' }],
      [issueA, issueB]
    )
    client.setQueryData(
      ['beads', 'list', '/fake', { status: 'closed' }],
      [issueB]
    )
    client.setQueryData(['beads', 'show', '/fake', 'task-1'], issueA)

    // Pending promise so the cache patch is observable before
    // the mutation resolves.
    let resolveUpdate!: (v: { status: 'ok'; data: Issue }) => void
    mockBdUpdate.mockImplementation(
      () =>
        new Promise(resolve => {
          resolveUpdate = resolve
        })
    )

    const { result } = renderHook(
      () =>
        useIssueFieldUpdate({
          cwd: '/fake',
          issueId: 'task-1',
          buildInput: descriptionBuildInput,
          applyToIssue: descriptionApplyToIssue,
        }),
      { wrapper: Wrapper }
    )

    act(() => {
      result.current.mutate('new description')
    })

    await waitFor(() => {
      // The list variants are patched immediately, before the
      // bd call resolves.
      const openVariant = client.getQueryData<Issue[]>([
        'beads',
        'list',
        '/fake',
        { status: 'open' },
      ])
      expect(openVariant?.find(i => i.id === 'task-1')?.description).toBe(
        'new description'
      )
      const closedVariant = client.getQueryData<Issue[]>([
        'beads',
        'list',
        '/fake',
        { status: 'closed' },
      ])
      expect(
        closedVariant?.find(i => i.id === 'task-1')?.description
      ).toBeUndefined() // task-1 was never in the closed list
      // task-2 is untouched in both lists
      expect(openVariant?.find(i => i.id === 'task-2')?.description).toBeNull()
      expect(
        closedVariant?.find(i => i.id === 'task-2')?.description
      ).toBeNull()
      // The show slot is patched too.
      const show = client.getQueryData<Issue>([
        'beads',
        'show',
        '/fake',
        'task-1',
      ])
      expect(show?.description).toBe('new description')
    })

    // Resolve the pending bd call so the test's afterEach (if
    // any) doesn't hang on an outstanding promise.
    await act(async () => {
      resolveUpdate({ status: 'ok', data: { ...issueA, description: 'new' } })
      // Let the onSuccess handler settle.
      await Promise.resolve()
    })
  })

  it('handles a missing show slot (detail drawer never mounted) without crashing', async () => {
    const issueA = makeIssue('task-1')
    const { Wrapper, client } = makeWrapper()
    // Only seed the list cache; the show slot is empty.
    client.setQueryData(
      ['beads', 'list', '/fake', { status: 'open' }],
      [issueA]
    )

    let resolveUpdate!: (v: { status: 'ok'; data: Issue }) => void
    mockBdUpdate.mockImplementation(
      () =>
        new Promise(resolve => {
          resolveUpdate = resolve
        })
    )

    const { result } = renderHook(
      () =>
        useIssueFieldUpdate({
          cwd: '/fake',
          issueId: 'task-1',
          buildInput: descriptionBuildInput,
          applyToIssue: descriptionApplyToIssue,
        }),
      { wrapper: Wrapper }
    )

    // The mutation should fire without throwing even though
    // the show slot was never seeded.
    expect(() => {
      act(() => {
        result.current.mutate('new')
      })
    }).not.toThrow()

    // List variant is patched.
    await waitFor(() => {
      const openVariant = client.getQueryData<Issue[]>([
        'beads',
        'list',
        '/fake',
        { status: 'open' },
      ])
      expect(openVariant?.find(i => i.id === 'task-1')?.description).toBe('new')
    })

    await act(async () => {
      resolveUpdate({ status: 'ok', data: { ...issueA, description: 'new' } })
      await Promise.resolve()
    })
  })

  it('skips list variants that have no data or do not hold the issue', async () => {
    const issueB = makeIssue('task-2')
    const { Wrapper, client } = makeWrapper()
    const otherKey = ['beads', 'list', '/fake', { status: 'closed' }]
    const pendingKey = ['beads', 'list', '/fake', { status: 'blocked' }]
    client.setQueryData(otherKey, [issueB])
    client.getQueryCache().build(client, { queryKey: pendingKey })
    mockBdUpdate.mockResolvedValue({ status: 'ok', data: makeIssue('task-1') })

    const { result } = renderHook(
      () =>
        useIssueFieldUpdate({
          cwd: '/fake',
          issueId: 'task-1',
          buildInput: descriptionBuildInput,
          applyToIssue: descriptionApplyToIssue,
        }),
      { wrapper: Wrapper }
    )
    await act(() => result.current.mutateAsync('new'))

    expect(client.getQueryData(otherKey)).toEqual([issueB])
    expect(client.getQueryData(pendingKey)).toBeUndefined()
  })
})

describe('useIssueFieldUpdate — onError revert', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('reverts both the list variants and the show slot, logs, and toasts formatError', async () => {
    const issueA = makeIssue('task-1')
    const originalList: Issue[] = [issueA]
    const { Wrapper, client } = makeWrapper()
    client.setQueryData(
      ['beads', 'list', '/fake', { status: 'open' }],
      [...originalList]
    )
    client.setQueryData(['beads', 'show', '/fake', 'task-1'], issueA)

    mockBdUpdate.mockRejectedValue({ type: 'NonZeroExit', stderr: 'disk full' })

    const { result } = renderHook(
      () =>
        useIssueFieldUpdate({
          cwd: '/fake',
          issueId: 'task-1',
          buildInput: descriptionBuildInput,
          applyToIssue: descriptionApplyToIssue,
          errorLogMessage: 'description update failed',
          errorFallback: 'Failed to update description.',
        }),
      { wrapper: Wrapper }
    )

    await act(async () => {
      try {
        await result.current.mutateAsync('will fail')
      } catch {
        // expected
      }
    })

    // Both cache slots reverted to the pre-update values.
    const listAfter = client.getQueryData<Issue[]>([
      'beads',
      'list',
      '/fake',
      { status: 'open' },
    ])
    expect(listAfter).toEqual(originalList)
    const showAfter = client.getQueryData<Issue>([
      'beads',
      'show',
      '/fake',
      'task-1',
    ])
    expect(showAfter).toEqual(issueA)
    expect(showAfter?.description).toBeNull()

    // logger.error uses the caller's diagnostic message.
    expect(mockLogger.error).toHaveBeenCalledWith(
      'description update failed',
      expect.objectContaining({ err: expect.anything() })
    )

    // toast.error surfaces the stderr from the failed bd call
    // (formatError returns `bd failed: disk full`, which
    // contains the substring the assertion targets).
    expect(mockToast.error).toHaveBeenCalledTimes(1)
    const callArg = (mockToast.error.mock.calls[0] as unknown[])[0]
    expect(callArg).toContain('disk full')
  })

  it('falls back to errorFallback when the error has no extractable message', async () => {
    const issueA = makeIssue('task-1')
    const { Wrapper, client } = makeWrapper()
    client.setQueryData(
      ['beads', 'list', '/fake', { status: 'open' }],
      [issueA]
    )
    client.setQueryData(['beads', 'show', '/fake', 'task-1'], issueA)

    mockBdUpdate.mockRejectedValue(undefined)

    const { result } = renderHook(
      () =>
        useIssueFieldUpdate({
          cwd: '/fake',
          issueId: 'task-1',
          buildInput: descriptionBuildInput,
          applyToIssue: descriptionApplyToIssue,
          errorFallback: 'Could not save.',
        }),
      { wrapper: Wrapper }
    )

    await act(async () => {
      try {
        await result.current.mutateAsync('will fail')
      } catch {
        // expected
      }
    })

    // formatError(undefined, 'Could not save.') returns the
    // fallback string.
    expect(mockToast.error).toHaveBeenCalledWith('Could not save.')
  })

  it('logs and toasts without touching the cache when mutation context is undefined', async () => {
    // ponytail: remove onMutate from the built mutation so TanStack
    // invokes onError with an undefined context. This exercises the
    // false side of `context?.patched` without relying on an
    // impossible public mutation path that skips onMutate.
    const issueA = makeIssue('task-1')
    const { Wrapper, client } = makeWrapper()
    const listKey = ['beads', 'list', '/fake', { status: 'open' }]
    const showKey = ['beads', 'show', '/fake', 'task-1']
    client.setQueryData(listKey, [issueA])
    client.setQueryData(showKey, issueA)

    const mutationCache = client.getMutationCache()
    const originalBuild = mutationCache.build.bind(mutationCache)
    vi.spyOn(mutationCache, 'build').mockImplementation(
      (clientArg, options, state) => {
        const mutation = originalBuild(clientArg, options, state)
        mutation.options.onMutate = undefined
        return mutation
      }
    )

    const err = { type: 'NonZeroExit', stderr: 'context missing' }
    mockBdUpdate.mockRejectedValue(err)

    const { result } = renderHook(
      () =>
        useIssueFieldUpdate({
          cwd: '/fake',
          issueId: 'task-1',
          buildInput: descriptionBuildInput,
          applyToIssue: descriptionApplyToIssue,
        }),
      { wrapper: Wrapper }
    )

    await act(async () => {
      await expect(result.current.mutateAsync('will fail')).rejects.toEqual(err)
    })
    await waitFor(() => {
      expect(result.current.isError).toBe(true)
    })

    expect(client.getQueryData<Issue[]>(listKey)).toEqual([issueA])
    expect(client.getQueryData<Issue>(showKey)).toEqual(issueA)
    expect(mockLogger.error).toHaveBeenCalledWith(
      'issue field update failed',
      expect.objectContaining({ err })
    )
    expect(mockToast.error).toHaveBeenCalledWith(
      expect.stringContaining('context missing')
    )
  })
})

describe('useIssueFieldUpdate — per-issue rollback', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  function renderUpdate(
    issueId: string,
    Wrapper: ReturnType<typeof makeWrapper>['Wrapper']
  ) {
    return renderHook(
      () =>
        useIssueFieldUpdate({
          cwd: '/fake',
          issueId,
          buildInput: descriptionBuildInput,
          applyToIssue: descriptionApplyToIssue,
        }),
      { wrapper: Wrapper }
    )
  }

  it('keeps a parallel edit of another issue when one edit fails', async () => {
    const { Wrapper, client } = makeWrapper()
    const listKey = ['beads', 'list', '/fake', {}]
    client.setQueryData(listKey, [makeIssue('task-1'), makeIssue('task-2')])

    let rejectFirst!: (e: unknown) => void
    mockBdUpdate.mockImplementation((_cwd: string, id: string) =>
      id === 'task-1'
        ? new Promise((_resolve, reject) => {
            rejectFirst = reject
          })
        : Promise.resolve({
            status: 'ok',
            data: makeIssue('task-2', { description: 'saved' }),
          })
    )

    const first = renderUpdate('task-1', Wrapper)
    const second = renderUpdate('task-2', Wrapper)

    let failed!: Promise<unknown>
    await act(async () => {
      failed = first.result.current.mutateAsync('lost').catch(() => undefined)
      await Promise.resolve()
    })
    await act(() => second.result.current.mutateAsync('saved'))
    await act(async () => {
      rejectFirst({ type: 'NonZeroExit', stderr: 'locked' })
      await failed
    })

    const list = client.getQueryData<Issue[]>(listKey)
    expect(list?.find(i => i.id === 'task-1')?.description).toBeNull()
    expect(list?.find(i => i.id === 'task-2')?.description).toBe('saved')
  })

  it('does not clobber a newer row that replaced the optimistic one', async () => {
    const { Wrapper, client } = makeWrapper()
    const listKey = ['beads', 'list', '/fake', {}]
    const showKey = ['beads', 'show', '/fake', 'task-1']
    client.setQueryData(listKey, [makeIssue('task-1')])
    client.setQueryData(showKey, makeIssue('task-1'))

    let reject!: (e: unknown) => void
    mockBdUpdate.mockImplementation(
      () =>
        new Promise((_resolve, rej) => {
          reject = rej
        })
    )
    const { result } = renderUpdate('task-1', Wrapper)

    let failed!: Promise<unknown>
    await act(async () => {
      failed = result.current.mutateAsync('mine').catch(() => undefined)
      await Promise.resolve()
    })
    await waitFor(() =>
      expect(client.getQueryData<Issue>(showKey)?.description).toBe('mine')
    )

    // A watcher event lands with someone else's write.
    const theirs = makeIssue('task-1', { description: 'theirs' })
    client.setQueryData(listKey, [theirs])
    client.setQueryData(showKey, theirs)

    await act(async () => {
      reject({ type: 'NonZeroExit', stderr: 'conflict' })
      await failed
    })

    expect(client.getQueryData<Issue[]>(listKey)?.[0]?.description).toBe(
      'theirs'
    )
    expect(client.getQueryData<Issue>(showKey)?.description).toBe('theirs')
  })

  it('rolls back into a list that was emptied meanwhile without crashing', async () => {
    const { Wrapper, client } = makeWrapper()
    const listKey = ['beads', 'list', '/fake', {}]
    client.setQueryData(listKey, [makeIssue('task-1')])
    let reject!: (e: unknown) => void
    mockBdUpdate.mockImplementation(
      () =>
        new Promise((_resolve, rej) => {
          reject = rej
        })
    )
    const { result } = renderUpdate('task-1', Wrapper)
    let failed!: Promise<unknown>
    await act(async () => {
      failed = result.current.mutateAsync('mine').catch(() => undefined)
      await Promise.resolve()
    })
    await waitFor(() =>
      expect(client.getQueryData<Issue[]>(listKey)?.[0]?.description).toBe(
        'mine'
      )
    )
    client.removeQueries({ queryKey: listKey })

    await act(async () => {
      reject({ type: 'NonZeroExit', stderr: 'gone' })
      await failed
    })
    expect(client.getQueryData(listKey)).toBeUndefined()
    expect(mockToast.error).toHaveBeenCalled()
  })

  it('invalidates the show slot after a write and the lists after a failure', async () => {
    const { Wrapper, client } = makeWrapper()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    mockBdUpdate.mockResolvedValueOnce({
      status: 'ok',
      data: makeIssue('task-1'),
    })
    const { result } = renderUpdate('task-1', Wrapper)
    await act(() => result.current.mutateAsync('ok'))
    expect(invalidate).toHaveBeenCalledTimes(1)
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['beads', 'show', '/fake', 'task-1'],
    })

    invalidate.mockClear()
    mockBdUpdate.mockRejectedValueOnce({ type: 'NonZeroExit', stderr: 'x' })
    await act(() => result.current.mutateAsync('bad').catch(() => undefined))
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['beads', 'list', '/fake'],
    })
  })
})

describe('useIssueFieldUpdate — onSuccess reconcile', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('writes the freshly-returned issue into both list variants and the show slot', async () => {
    const issueA = makeIssue('task-1')
    const updated = makeIssue('task-1', { description: 'from server' })
    const { Wrapper, client } = makeWrapper()
    client.setQueryData(
      ['beads', 'list', '/fake', { status: 'open' }],
      [issueA]
    )
    client.setQueryData(['beads', 'show', '/fake', 'task-1'], issueA)

    mockBdUpdate.mockResolvedValue({ status: 'ok', data: updated })

    const { result } = renderHook(
      () =>
        useIssueFieldUpdate({
          cwd: '/fake',
          issueId: 'task-1',
          buildInput: descriptionBuildInput,
          applyToIssue: descriptionApplyToIssue,
        }),
      { wrapper: Wrapper }
    )

    await act(async () => {
      await result.current.mutateAsync('optimistic value')
    })

    // The freshly-returned issue (not the optimistic value)
    // is what lands in the cache, matching the InlineIssueEdit
    // contract that the watcher tick is belt-and-braces.
    const listAfter = client.getQueryData<Issue[]>([
      'beads',
      'list',
      '/fake',
      { status: 'open' },
    ])
    expect(listAfter?.find(i => i.id === 'task-1')?.description).toBe(
      'from server'
    )
    const showAfter = client.getQueryData<Issue>([
      'beads',
      'show',
      '/fake',
      'task-1',
    ])
    expect(showAfter?.description).toBe('from server')
  })

  it('keeps an undefined list value unchanged while reconciling a successful update', async () => {
    // ponytail: as with onMutate, setQueriesData has no callback
    // invocation for a missing query. Call the captured onSuccess
    // updater with undefined to cover its false-side ternary.
    const updated = makeIssue('task-1', { description: 'from server' })
    const { Wrapper, client } = makeWrapper()
    const setQueriesData = vi.spyOn(client, 'setQueriesData')
    mockBdUpdate.mockResolvedValue({ status: 'ok', data: updated })

    const { result } = renderHook(
      () =>
        useIssueFieldUpdate({
          cwd: '/fake',
          issueId: 'task-1',
          buildInput: descriptionBuildInput,
          applyToIssue: descriptionApplyToIssue,
        }),
      { wrapper: Wrapper }
    )

    await act(async () => {
      await result.current.mutateAsync('server value')
    })

    await waitFor(() => {
      expect(setQueriesData).toHaveBeenCalledTimes(1)
    })
    const updater = setQueriesData.mock.calls[0]?.[1] as (
      previous: Issue[] | undefined
    ) => Issue[] | undefined
    expect(updater(undefined)).toBeUndefined()
    expect(
      client.getQueryData<Issue>(['beads', 'show', '/fake', 'task-1'])
    ).toEqual(updated)
  })
})

describe('useIssueFieldUpdate — late answers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('drops the answer of an earlier edit that finishes last', async () => {
    let finishFirst: (v: unknown) => void = () => undefined
    mockBdUpdate
      .mockImplementationOnce(
        () => new Promise(resolve => (finishFirst = resolve))
      )
      .mockResolvedValueOnce({
        status: 'ok',
        data: makeIssue('task-1', { description: 'second' }),
      })
    const { Wrapper, client } = makeWrapper()
    client.setQueryData(['beads', 'list', '/fake', {}], [makeIssue('task-1')])
    const { result } = renderHook(
      () =>
        useIssueFieldUpdate({
          cwd: '/fake',
          issueId: 'task-1',
          buildInput: descriptionBuildInput,
          applyToIssue: descriptionApplyToIssue,
        }),
      { wrapper: Wrapper }
    )

    let first: Promise<unknown> = Promise.resolve()
    await act(async () => {
      first = result.current.mutateAsync('first')
      await result.current.mutateAsync('second')
    })
    await act(async () => {
      finishFirst({
        status: 'ok',
        data: makeIssue('task-1', { description: 'first' }),
      })
      await first
    })

    const list = client.getQueryData<Issue[]>(['beads', 'list', '/fake', {}])
    expect(list?.[0]?.description).toBe('second')
    expect(
      client.getQueryData<Issue>(['beads', 'show', '/fake', 'task-1'])
        ?.description
    ).toBe('second')
  })

  it('takes a watcher row held back during the edit from a confirmed read', async () => {
    let finish: (v: unknown) => void = () => undefined
    mockBdUpdate.mockImplementationOnce(
      () => new Promise(resolve => (finish = resolve))
    )
    mockWatcherConfirm.mockResolvedValueOnce({
      status: 'ok',
      data: {
        session: 1,
        revision: 3,
        issues: [makeIssue('task-1', { description: 'confirmed' })],
      },
    })
    const { Wrapper, client } = makeWrapper()
    client.setQueryData(['beads', 'list', '/fake', {}], [makeIssue('task-1')])
    const { result } = renderHook(
      () =>
        useIssueFieldUpdate({
          cwd: '/fake',
          issueId: 'task-1',
          buildInput: descriptionBuildInput,
          applyToIssue: descriptionApplyToIssue,
        }),
      { wrapper: Wrapper }
    )
    let pending: Promise<unknown> = Promise.resolve()
    await act(async () => {
      pending = result.current.mutateAsync('mine')
      await Promise.resolve()
    })
    // A watcher batch arrived while the write was in flight.
    deferRow('/fake', 'task-1')
    await act(async () => {
      finish({
        status: 'ok',
        data: makeIssue('task-1', { description: 'mine' }),
      })
      await pending
    })
    expect(mockWatcherConfirm).toHaveBeenCalledWith('/fake', ['task-1'])
    expect(
      client.getQueryData<Issue[]>(['beads', 'list', '/fake', {}])?.[0]
        ?.description
    ).toBe('confirmed')
  })

  it('a timeout after the commit writes once and shows the committed row', async () => {
    mockBdUpdate.mockRejectedValueOnce({ type: 'Timeout', seconds: 30 })
    mockWatcherConfirm.mockResolvedValueOnce({
      status: 'ok',
      data: {
        session: 1,
        revision: 2,
        issues: [makeIssue('task-1', { description: 'committed' })],
      },
    })
    const { Wrapper, client } = makeWrapper()
    client.setQueryData(['beads', 'list', '/fake', {}], [makeIssue('task-1')])
    const { result } = renderHook(
      () =>
        useIssueFieldUpdate({
          cwd: '/fake',
          issueId: 'task-1',
          buildInput: descriptionBuildInput,
          applyToIssue: descriptionApplyToIssue,
        }),
      { wrapper: Wrapper }
    )
    await act(async () => {
      await result.current.mutateAsync('committed').catch(() => undefined)
    })
    expect(mockBdUpdate).toHaveBeenCalledTimes(1)
    expect(
      client.getQueryData<Issue[]>(['beads', 'list', '/fake', {}])?.[0]
        ?.description
    ).toBe('committed')
  })
  it('keeps the optimistic row and its own toast quiet on an unclear write', async () => {
    mockBdUpdate.mockRejectedValueOnce({
      type: 'WriteUnclear',
      repo_path: '/fake',
      reason: 'timeout',
    })
    const { Wrapper, client } = makeWrapper()
    const listKey = ['beads', 'list', '/fake', {}]
    client.setQueryData(listKey, [makeIssue('task-1')])
    const { result } = renderHook(
      () =>
        useIssueFieldUpdate({
          cwd: '/fake',
          issueId: 'task-1',
          buildInput: descriptionBuildInput,
          applyToIssue: descriptionApplyToIssue,
        }),
      { wrapper: Wrapper }
    )
    await act(async () => {
      await result.current.mutateAsync('maybe').catch(() => undefined)
    })
    expect(mockBdUpdate).toHaveBeenCalledTimes(1)
    expect(client.getQueryData<Issue[]>(listKey)?.[0]?.description).toBe(
      'maybe'
    )
    expect(mockToast.error).not.toHaveBeenCalled()
    expect(mockLogger.warn).toHaveBeenCalled()
  })
})
