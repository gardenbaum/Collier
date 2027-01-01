/**
 * Tests for useIssueFieldUpdate — the shared optimistic mutation
 * hook for `commands.bdUpdate`.
 *
 * Contract:
 *   - mutationFn: `commands.bdUpdate(cwd, id, buildInput(value),
 *     optimistic)`. `optimistic` is `applyToRow` on the row the rows
 *     store holds (or on the last row sent while a write to the issue
 *     runs), `null` without `applyToRow` or without a row. Throws
 *     `result.error` on non-ok.
 *   - The hook never writes list rows: Rust sends them as batches.
 *   - onMutate: patches the cached detail (`['beads', 'show', cwd,
 *     id]`) with `applyToIssue`.
 *   - onError: puts the previous detail back where the optimistic one
 *     is still cached, logs and toasts. An unclear write keeps it.
 *   - onSuccess: the answer goes into the detail, unless a later edit
 *     of the issue started or the issue was deleted.
 *   - onSettled: rereads the detail; without a watcher also the list.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { useIssueFieldUpdate, writesInFlight } from './useIssueFieldUpdate'
import type { Issue, UpdateInput } from '@/lib/bindings'
import type { IssueRow } from '@/lib/tauri-bindings'
import { applyBatchToRows, getWorkspaceRows } from '@/lib/workspace-rows'
import { seedWorkspaceRows, watcherBatch } from '@/test/workspace-rows'

const { mockBdUpdate } = vi.hoisted(() => ({
  mockBdUpdate: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    bdUpdate: mockBdUpdate,
  },
}))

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

/** A list row, as `bd_list` and the watcher send it. */
function makeRow(id: string, overrides: Partial<IssueRow> = {}): IssueRow {
  return {
    id,
    title: `Issue ${id}`,
    status: 'open',
    priority: 2,
    issue_type: 'task',
    created_at: '2026-07-04T00:00:00Z',
    updated_at: null,
    closed_at: null,
    owner: null,
    assignee: null,
    labels: [],
    dependency_count: 0,
    dependent_count: 0,
    comment_count: 0,
    parent: null,
    external_ref: null,
    due_at: null,
    defer_until: null,
    lease_expires_at: null,
    heartbeat_at: null,
    ...overrides,
  }
}

/** A detail, as `bd_show` and `bd update` answer it. */
function makeIssue(id: string, overrides: Partial<Issue> = {}): Issue {
  return {
    ...makeRow(id),
    description: null,
    dependencies: [],
    dependents: [],
    acceptance_criteria: null,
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
const assigneeBuildInput = (value: string | null) => ({ assignee: value })
const assigneeApplyToRow = (row: IssueRow, value: string | null): IssueRow => ({
  ...row,
  assignee: value,
})
const assigneeApplyToIssue = (issue: Issue, value: string | null): Issue => ({
  ...issue,
  assignee: value,
})

const CWD = '/fake'
const SHOW = ['beads', 'show', CWD, 'task-1']

function renderUpdate(
  Wrapper: ReturnType<typeof makeWrapper>['Wrapper'],
  issueId = 'task-1',
  extra: { errorLogMessage?: string; errorFallback?: string } = {}
) {
  return renderHook(
    () =>
      useIssueFieldUpdate({
        cwd: CWD,
        issueId,
        buildInput: assigneeBuildInput,
        applyToRow: assigneeApplyToRow,
        applyToIssue: assigneeApplyToIssue,
        ...extra,
      }),
    { wrapper: Wrapper }
  )
}

/** A `bdUpdate` call the test answers by hand. */
function heldUpdate() {
  let resolve!: (value: unknown) => void
  let reject!: (error: unknown) => void
  mockBdUpdate.mockImplementationOnce(
    () =>
      new Promise((res, rej) => {
        resolve = res
        reject = rej
      })
  )
  return {
    resolve: (value: unknown) => resolve(value),
    reject: (error: unknown) => reject(error),
  }
}

const ok = (issue: Issue) => ({ status: 'ok', data: issue })

beforeEach(() => {
  vi.clearAllMocks()
  mockBdUpdate.mockReset()
})

describe('useIssueFieldUpdate — mutationFn', () => {
  it('sends buildInput(value) and the optimistic row of the list', async () => {
    seedWorkspaceRows(CWD, [makeRow('task-1'), makeRow('task-2')])
    mockBdUpdate.mockResolvedValue(ok(makeIssue('task-1', { assignee: 'new' })))
    const { Wrapper } = makeWrapper()
    const { result } = renderUpdate(Wrapper)

    await act(() => result.current.mutateAsync('new'))

    expect(mockBdUpdate).toHaveBeenCalledTimes(1)
    expect(mockBdUpdate).toHaveBeenCalledWith(
      CWD,
      'task-1',
      { assignee: 'new' },
      makeRow('task-1', { assignee: 'new' })
    )
    await waitFor(() => expect(result.current.data?.assignee).toBe('new'))
  })

  it('sends no row when the list does not hold the issue', async () => {
    seedWorkspaceRows(CWD, [makeRow('task-2')])
    mockBdUpdate.mockResolvedValue(ok(makeIssue('task-1')))
    const { Wrapper } = makeWrapper()
    const { result } = renderUpdate(Wrapper)
    await act(() => result.current.mutateAsync('new'))
    expect(mockBdUpdate).toHaveBeenCalledWith(
      CWD,
      'task-1',
      { assignee: 'new' },
      null
    )
  })

  it('sends no row for a field a row does not carry (no applyToRow)', async () => {
    seedWorkspaceRows(CWD, [makeRow('task-1')])
    mockBdUpdate.mockResolvedValue(
      ok(makeIssue('task-1', { description: 'text' }))
    )
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () =>
        useIssueFieldUpdate<string>({
          cwd: CWD,
          issueId: 'task-1',
          buildInput: description => ({ description }),
          applyToIssue: (issue, description) => ({ ...issue, description }),
        }),
      { wrapper: Wrapper }
    )
    await act(() => result.current.mutateAsync('text'))
    expect(mockBdUpdate).toHaveBeenCalledWith(
      CWD,
      'task-1',
      { description: 'text' },
      null
    )
  })

  it('reads the issue id from the payload when given a function', async () => {
    seedWorkspaceRows(CWD, [makeRow('task-1'), makeRow('task-2')])
    mockBdUpdate.mockResolvedValue(ok(makeIssue('task-2')))
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () =>
        useIssueFieldUpdate<{ id: string; status: string }>({
          cwd: CWD,
          issueId: value => value.id,
          buildInput: value => ({ status: value.status }),
          applyToRow: (row, value) => ({ ...row, status: value.status }),
          applyToIssue: (issue, value) => ({ ...issue, status: value.status }),
        }),
      { wrapper: Wrapper }
    )
    await act(() =>
      result.current.mutateAsync({ id: 'task-2', status: 'closed' })
    )
    expect(mockBdUpdate).toHaveBeenCalledWith(
      CWD,
      'task-2',
      { status: 'closed' },
      makeRow('task-2', { status: 'closed' })
    )
  })

  it('builds a second edit on the row the first one sent', async () => {
    // The first optimistic row comes back as a batch only after an
    // IPC round trip; a second edit before that must not show the
    // first field's old value.
    seedWorkspaceRows(CWD, [makeRow('task-1')])
    const first = heldUpdate()
    const second = heldUpdate()
    const { Wrapper } = makeWrapper()
    const { result } = renderHook(
      () =>
        useIssueFieldUpdate<UpdateInput>({
          cwd: CWD,
          issueId: 'task-1',
          buildInput: value => value,
          applyToRow: (row, value) => ({
            ...row,
            status: value.status ?? row.status,
            priority: value.priority ?? row.priority,
          }),
          applyToIssue: issue => issue,
        }),
      { wrapper: Wrapper }
    )
    let writes: Promise<unknown>[] = []
    await act(async () => {
      writes = [
        result.current.mutateAsync({ status: 'closed' }),
        result.current.mutateAsync({ priority: 0 }),
      ]
      await Promise.resolve()
    })
    await waitFor(() => expect(mockBdUpdate).toHaveBeenCalledTimes(2))
    expect(mockBdUpdate.mock.calls[1]?.[3]).toEqual(
      makeRow('task-1', { status: 'closed', priority: 0 })
    )
    expect(writesInFlight()).toBe(1)
    await act(async () => {
      first.resolve(ok(makeIssue('task-1', { status: 'closed' })))
      second.resolve(ok(makeIssue('task-1', { status: 'closed', priority: 0 })))
      await Promise.all(writes)
    })
    // Nothing is kept once every write settled.
    expect(writesInFlight()).toBe(0)
  })

  it('throws result.error when the IPC call returns a non-ok status', async () => {
    const err = { type: 'NonZeroExit', code: 1, stdout: '', stderr: 'nope' }
    mockBdUpdate.mockResolvedValue({ status: 'error', error: err })
    const { Wrapper } = makeWrapper()
    const { result } = renderUpdate(Wrapper)
    await act(async () => {
      await expect(result.current.mutateAsync('x')).rejects.toEqual(err)
    })
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.error).toEqual(err)
    expect(writesInFlight()).toBe(0)
  })
})

describe('useIssueFieldUpdate — the list belongs to Rust', () => {
  it('writes no list row: not on start, success or failure', async () => {
    seedWorkspaceRows(CWD, [makeRow('task-1'), makeRow('task-2')])
    const rows = getWorkspaceRows(CWD)
    const { Wrapper, client } = makeWrapper()
    const { result } = renderUpdate(Wrapper)

    const held = heldUpdate()
    let write: Promise<unknown> = Promise.resolve()
    await act(async () => {
      write = result.current.mutateAsync('mine')
      await Promise.resolve()
    })
    await waitFor(() => expect(mockBdUpdate).toHaveBeenCalledTimes(1))
    expect(getWorkspaceRows(CWD)).toBe(rows)
    await act(async () => {
      held.resolve(ok(makeIssue('task-1', { assignee: 'mine' })))
      await write
    })
    expect(getWorkspaceRows(CWD)).toBe(rows)

    mockBdUpdate.mockRejectedValueOnce({ type: 'NonZeroExit', stderr: 'x' })
    await act(() => result.current.mutateAsync('bad').catch(() => undefined))
    expect(getWorkspaceRows(CWD)).toBe(rows)
    expect(rows?.[0]?.assignee).toBeNull()

    // And no list query was created or filled on the way.
    const kinds = client
      .getQueryCache()
      .getAll()
      .map(query => query.queryKey[1])
    expect(kinds).not.toContain('list')
  })
})

describe('useIssueFieldUpdate — the detail', () => {
  it('patches the cached detail at once with applyToIssue', async () => {
    const { Wrapper, client } = makeWrapper()
    client.setQueryData(SHOW, makeIssue('task-1'))
    const held = heldUpdate()
    const { result } = renderUpdate(Wrapper)
    let write: Promise<unknown> = Promise.resolve()
    await act(async () => {
      write = result.current.mutateAsync('mine')
      await Promise.resolve()
    })
    await waitFor(() =>
      expect(client.getQueryData<Issue>(SHOW)?.assignee).toBe('mine')
    )
    await act(async () => {
      held.resolve(ok(makeIssue('task-1', { assignee: 'mine', priority: 0 })))
      await write
    })
    // The answer replaces the optimistic detail.
    expect(client.getQueryData<Issue>(SHOW)?.priority).toBe(0)
  })

  it('handles a missing detail (drawer never opened) and stores the answer', async () => {
    const { Wrapper, client } = makeWrapper()
    mockBdUpdate.mockResolvedValue(ok(makeIssue('task-1', { assignee: 'new' })))
    const { result } = renderUpdate(Wrapper)
    await act(() => result.current.mutateAsync('new'))
    expect(client.getQueryData<Issue>(SHOW)?.assignee).toBe('new')
  })

  it('puts the previous detail back, logs and toasts when bd refuses', async () => {
    const before = makeIssue('task-1', { assignee: 'old' })
    const { Wrapper, client } = makeWrapper()
    client.setQueryData(SHOW, before)
    const err = { type: 'NonZeroExit', code: 1, stdout: '', stderr: 'locked' }
    mockBdUpdate.mockRejectedValue(err)
    const { result } = renderUpdate(Wrapper, 'task-1', {
      errorLogMessage: 'assignee update failed',
    })
    await act(() => result.current.mutateAsync('lost').catch(() => undefined))
    expect(client.getQueryData<Issue>(SHOW)).toEqual(before)
    expect(mockLogger.error).toHaveBeenCalledWith(
      'assignee update failed',
      expect.objectContaining({ err })
    )
    expect(mockToast.error).toHaveBeenCalledWith(
      expect.stringContaining('locked')
    )
  })

  it('offers to take over a claim another actor holds', async () => {
    const { Wrapper } = makeWrapper()
    const held = { type: 'ClaimHeld', id: 'task-1', holder: 'agent-ada' }
    mockBdUpdate
      .mockResolvedValueOnce({ status: 'error', error: held })
      .mockResolvedValueOnce(ok(makeIssue('task-1', { assignee: 'bob' })))
    const { result } = renderUpdate(Wrapper)
    await act(() => result.current.mutateAsync('bob').catch(() => undefined))
    expect(mockBdUpdate).toHaveBeenLastCalledWith(
      CWD,
      'task-1',
      { assignee: 'bob' },
      null
    )
    const [message, options] = mockToast.error.mock.calls[0] as [
      string,
      { action: { label: string; onClick: () => void } },
    ]
    expect(message).toContain('agent-ada')
    expect(options.action.label).toBe('Take over')
    act(() => options.action.onClick())
    await waitFor(() => expect(mockBdUpdate).toHaveBeenCalledTimes(2))
    expect(mockBdUpdate).toHaveBeenLastCalledWith(
      CWD,
      'task-1',
      { assignee: 'bob', takeOver: true },
      null
    )
  })

  it('takes over the issue that failed, even after the view moved on', async () => {
    const { Wrapper } = makeWrapper()
    const held = { type: 'ClaimHeld', id: 'task-1', holder: 'agent-ada' }
    mockBdUpdate
      .mockResolvedValueOnce({ status: 'error', error: held })
      .mockResolvedValueOnce({ status: 'error', error: held })
    const { result, rerender } = renderHook(
      ({ id }: { id: string }) =>
        useIssueFieldUpdate({
          cwd: CWD,
          issueId: id,
          buildInput: assigneeBuildInput,
          applyToRow: assigneeApplyToRow,
          applyToIssue: assigneeApplyToIssue,
        }),
      { wrapper: Wrapper, initialProps: { id: 'task-1' } }
    )
    await act(() => result.current.mutateAsync('bob').catch(() => undefined))
    rerender({ id: 'task-2' })
    const [, options] = mockToast.error.mock.calls[0] as [
      string,
      { action: { onClick: () => void } },
    ]
    act(() => options.action.onClick())
    await waitFor(() => expect(mockBdUpdate).toHaveBeenCalledTimes(2))
    expect(mockBdUpdate).toHaveBeenLastCalledWith(
      CWD,
      'task-1',
      { assignee: 'bob', takeOver: true },
      null
    )
    await waitFor(() => expect(mockToast.error).toHaveBeenCalledTimes(2))
  })

  it('falls back to errorFallback when the error has no extractable message', async () => {
    const { Wrapper } = makeWrapper()
    mockBdUpdate.mockRejectedValue(undefined)
    const { result } = renderUpdate(Wrapper, 'task-1', {
      errorFallback: 'Custom fallback',
    })
    await act(() => result.current.mutateAsync('x').catch(() => undefined))
    expect(mockToast.error).toHaveBeenCalledWith('Custom fallback')
  })

  it('logs and toasts without touching the cache when mutation context is undefined', async () => {
    // Remove onMutate from the built mutation so TanStack invokes
    // onError with an undefined context.
    const issue = makeIssue('task-1')
    const { Wrapper, client } = makeWrapper()
    client.setQueryData(SHOW, issue)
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
    const { result } = renderUpdate(Wrapper)
    await act(async () => {
      await expect(result.current.mutateAsync('will fail')).rejects.toEqual(err)
    })
    expect(client.getQueryData<Issue>(SHOW)).toEqual(issue)
    expect(mockLogger.error).toHaveBeenCalledWith(
      'issue field update failed',
      expect.objectContaining({ err })
    )
    expect(mockToast.error).toHaveBeenCalledWith(
      expect.stringContaining('context missing')
    )
  })

  it('keeps a parallel edit of another issue when one edit fails', async () => {
    const { Wrapper, client } = makeWrapper()
    const other = ['beads', 'show', CWD, 'task-2']
    client.setQueryData(SHOW, makeIssue('task-1'))
    client.setQueryData(other, makeIssue('task-2'))
    const held = heldUpdate()
    mockBdUpdate.mockResolvedValueOnce(
      ok(makeIssue('task-2', { assignee: 'saved' }))
    )
    const first = renderUpdate(Wrapper, 'task-1')
    const second = renderUpdate(Wrapper, 'task-2')

    let failed: Promise<unknown> = Promise.resolve()
    await act(async () => {
      failed = first.result.current.mutateAsync('lost').catch(() => undefined)
      await Promise.resolve()
    })
    await waitFor(() => expect(mockBdUpdate).toHaveBeenCalledTimes(1))
    await act(() => second.result.current.mutateAsync('saved'))
    await act(async () => {
      held.reject({ type: 'NonZeroExit', stderr: 'locked' })
      await failed
    })
    expect(client.getQueryData<Issue>(SHOW)?.assignee).toBeNull()
    expect(client.getQueryData<Issue>(other)?.assignee).toBe('saved')
  })

  it('does not clobber a newer detail that replaced the optimistic one', async () => {
    const { Wrapper, client } = makeWrapper()
    client.setQueryData(SHOW, makeIssue('task-1'))
    const held = heldUpdate()
    const { result } = renderUpdate(Wrapper)
    let failed: Promise<unknown> = Promise.resolve()
    await act(async () => {
      failed = result.current.mutateAsync('mine').catch(() => undefined)
      await Promise.resolve()
    })
    await waitFor(() =>
      expect(client.getQueryData<Issue>(SHOW)?.assignee).toBe('mine')
    )
    // A reread lands with someone else's write.
    client.setQueryData(SHOW, makeIssue('task-1', { assignee: 'theirs' }))
    await act(async () => {
      held.reject({ type: 'NonZeroExit', stderr: 'conflict' })
      await failed
    })
    expect(client.getQueryData<Issue>(SHOW)?.assignee).toBe('theirs')
  })

  it('keeps the optimistic detail and its own toast quiet on an unclear write', async () => {
    mockBdUpdate.mockRejectedValueOnce({
      type: 'WriteUnclear',
      repo_path: CWD,
      reason: 'timeout',
    })
    const { Wrapper, client } = makeWrapper()
    client.setQueryData(SHOW, makeIssue('task-1'))
    const { result } = renderUpdate(Wrapper)
    await act(() => result.current.mutateAsync('maybe').catch(() => undefined))
    // The write is never repeated.
    expect(mockBdUpdate).toHaveBeenCalledTimes(1)
    expect(client.getQueryData<Issue>(SHOW)?.assignee).toBe('maybe')
    expect(mockToast.error).not.toHaveBeenCalled()
    expect(mockLogger.warn).toHaveBeenCalled()
  })
})

describe('useIssueFieldUpdate — late answers', () => {
  it('drops the answer of an earlier edit that finishes last', async () => {
    const first = heldUpdate()
    mockBdUpdate.mockResolvedValueOnce(
      ok(makeIssue('task-1', { assignee: 'second' }))
    )
    const { Wrapper, client } = makeWrapper()
    client.setQueryData(SHOW, makeIssue('task-1'))
    const { result } = renderUpdate(Wrapper)

    let early: Promise<unknown> = Promise.resolve()
    await act(async () => {
      early = result.current.mutateAsync('first')
      await result.current.mutateAsync('second')
    })
    expect(client.getQueryData<Issue>(SHOW)?.assignee).toBe('second')
    await act(async () => {
      first.resolve(ok(makeIssue('task-1', { assignee: 'first' })))
      await early
    })
    expect(client.getQueryData<Issue>(SHOW)?.assignee).toBe('second')
    expect(writesInFlight()).toBe(0)
  })

  it('does not bring back the detail of an issue deleted meanwhile', async () => {
    seedWorkspaceRows(CWD, [makeRow('task-1'), makeRow('task-2')])
    const held = heldUpdate()
    const { Wrapper, client } = makeWrapper()
    const { result } = renderUpdate(Wrapper)
    let write: Promise<unknown> = Promise.resolve()
    await act(async () => {
      write = result.current.mutateAsync('mine')
      await Promise.resolve()
    })
    await waitFor(() => expect(mockBdUpdate).toHaveBeenCalledTimes(1))
    // The watcher reports the issue deleted while the write runs.
    applyBatchToRows(watcherBatch(CWD, { deleted: ['task-1'] }))
    await act(async () => {
      held.resolve(ok(makeIssue('task-1', { assignee: 'mine' })))
      await write
    })
    expect(client.getQueryData<Issue>(SHOW)).toBeUndefined()
  })
})

describe('useIssueFieldUpdate — after the write', () => {
  it('rereads the detail, and the list too when no watcher feeds it', async () => {
    const { Wrapper, client } = makeWrapper()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    mockBdUpdate.mockResolvedValueOnce(ok(makeIssue('task-1')))
    const { result } = renderUpdate(Wrapper)
    await act(() => result.current.mutateAsync('ok'))
    expect(invalidate.mock.calls.map(call => call[0])).toEqual([
      { queryKey: SHOW },
      { queryKey: ['beads', 'rows', CWD], exact: true },
    ])
  })

  it('leaves the list to the watcher once it feeds the workspace', async () => {
    applyBatchToRows(
      watcherBatch(CWD, { kind: 'baseline', upserts: [makeRow('task-1')] })
    )
    const { Wrapper, client } = makeWrapper()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    mockBdUpdate.mockRejectedValueOnce({ type: 'NonZeroExit', stderr: 'x' })
    const { result } = renderUpdate(Wrapper)
    await act(() => result.current.mutateAsync('bad').catch(() => undefined))
    expect(invalidate.mock.calls.map(call => call[0])).toEqual([
      { queryKey: SHOW },
    ])
  })
})
