/**
 * Tests for useBeadList — the full issue list of a workspace.
 *
 * Contract:
 *   - `data` is what the workspace rows store holds.
 *   - One loader query (`['beads', 'rows', cwd]`) calls
 *     `commands.bdList(cwd, {})` once and seeds the store.
 *   - A watcher batch that arrives while the load runs wins.
 *   - Once the watcher feeds the workspace, the loader asks it for a
 *     read instead of loading the list.
 *   - A failed load is the hook's error.
 *   - Disabled when `cwd === null`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { loadWorkspaceRows, useBeadList } from './useBeadList'
import type { IssueRow } from '@/lib/tauri-bindings'
import { applyBatchToRows, getWorkspaceRows } from '@/lib/workspace-rows'
import { seedWorkspaceRows, watcherBatch } from '@/test/workspace-rows'

const { mockBdList, mockWatcherRefresh, mockBdCachedRows } = vi.hoisted(() => ({
  mockBdList: vi.fn(),
  mockWatcherRefresh: vi.fn(),
  mockBdCachedRows: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    bdList: mockBdList,
    watcherRefresh: mockWatcherRefresh,
    bdCachedRows: mockBdCachedRows,
  },
}))

/** Minimal list-row fixture — only the fields the hook reads are
 * populated. The hook treats the result as opaque, but the
 * contract test pins `id` so an accidental filter side-effect
 * would surface. */
function makeIssue(id: string, overrides: Partial<IssueRow> = {}): IssueRow {
  return {
    id,
    title: `Issue ${id}`,
    status: 'open',
    priority: 2,
    issue_type: 'task',
    created_at: '2026-06-16T00:00:00Z',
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

function makeClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
    },
  })
}

function makeWrapper(client: QueryClient = makeClient()) {
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
  return Wrapper
}

const baseline = (cwd: string, upserts: IssueRow[]) =>
  applyBatchToRows(watcherBatch(cwd, { kind: 'baseline', upserts }))

describe('useBeadList', () => {
  beforeEach(() => {
    mockBdList.mockReset()
    mockWatcherRefresh.mockReset()
    mockBdCachedRows.mockReset()
    mockBdCachedRows.mockResolvedValue(null)
  })

  it('shows the start cache at once, marked, until bd answers', async () => {
    const saved = '2026-12-26T09:00:00Z'
    mockBdCachedRows.mockResolvedValue({
      rows: [makeIssue('old-1')],
      savedAt: saved,
    })
    let answer: (value: unknown) => void = () => undefined
    mockBdList.mockReturnValue(new Promise(resolve => (answer = resolve)))

    const { result } = renderHook(() => useBeadList('/cached'), {
      wrapper: makeWrapper(),
    })

    await waitFor(() => {
      expect(result.current.data?.map(r => r.id)).toEqual(['old-1'])
    })
    expect(result.current.cachedAt).toBe(saved)

    act(() => answer({ status: 'ok', data: [makeIssue('new-1')] }))
    await waitFor(() => {
      expect(result.current.data?.map(r => r.id)).toEqual(['new-1'])
    })
    expect(result.current.cachedAt).toBeNull()
  })

  it('calls commands.bdList(cwd, {}) exactly once and returns the data array on ok', async () => {
    const issues = [makeIssue('task-1'), makeIssue('task-2')]
    mockBdList.mockResolvedValue({ status: 'ok', data: issues })

    const { result } = renderHook(() => useBeadList('/fake'), {
      wrapper: makeWrapper(),
    })

    await waitFor(() => {
      expect(result.current.data).toEqual(issues)
    })
    expect(mockBdList).toHaveBeenCalledTimes(1)
    expect(mockBdList).toHaveBeenCalledWith('/fake', {})
    expect(result.current.isLoading).toBe(false)
    expect(result.current.error).toBeNull()
  })

  it('surfaces the typed error when the IPC call fails', async () => {
    mockBdList.mockResolvedValue({
      status: 'error',
      error: {
        type: 'NonZeroExit',
        code: 1,
        stdout: '',
        stderr: 'fatal: not a beads repository',
      },
    })

    const { result } = renderHook(() => useBeadList('/fake'), {
      wrapper: makeWrapper(),
    })

    await waitFor(() => {
      expect(result.current.error).not.toBeNull()
    })
    // data stays undefined on error so consumers fall through to
    // their own error UI (EpicView renders `formatError`,
    // StatusOverviewView renders `formatError`).
    expect(result.current.data).toBeUndefined()
    expect(result.current.isLoading).toBe(false)
  })

  it('does not fire the query when cwd is null', () => {
    mockBdList.mockResolvedValue({ status: 'ok', data: [] })

    const { result } = renderHook(() => useBeadList(null), {
      wrapper: makeWrapper(),
    })

    expect(result.current.data).toBeUndefined()
    expect(result.current.isLoading).toBe(false)
    expect(result.current.error).toBeNull()
    expect(mockBdList).not.toHaveBeenCalled()
  })

  it('keeps the loader under a key of its own, not a list key', async () => {
    mockBdList.mockResolvedValue({ status: 'ok', data: [] })
    const client = makeClient()
    renderHook(() => useBeadList('/fake'), { wrapper: makeWrapper(client) })
    await waitFor(() => {
      const keys = client
        .getQueryCache()
        .findAll()
        .map(q => JSON.stringify(q.queryKey))
      expect(keys).toEqual([JSON.stringify(['beads', 'rows', '/fake'])])
    })
    // The rows are in the store, not in the query.
    expect(getWorkspaceRows('/fake')).toEqual([])
    expect(client.getQueryData(['beads', 'rows', '/fake'])).toBe(0)
  })

  it('shows rows the store already holds while the load runs', () => {
    seedWorkspaceRows('/fake', [makeIssue('task-1')])
    mockBdList.mockReturnValue(new Promise(() => undefined))
    const { result } = renderHook(() => useBeadList('/fake'), {
      wrapper: makeWrapper(),
    })
    expect(result.current.data?.map(i => i.id)).toEqual(['task-1'])
    expect(result.current.isLoading).toBe(false)
  })

  it('follows the store: a batch re-renders, the array is stable between', async () => {
    mockBdList.mockResolvedValue({ status: 'ok', data: [makeIssue('task-1')] })
    const { result, rerender } = renderHook(() => useBeadList('/fake'), {
      wrapper: makeWrapper(),
    })
    await waitFor(() => expect(result.current.data).toHaveLength(1))
    const first = result.current.data
    rerender()
    expect(result.current.data).toBe(first)
    act(
      () =>
        void applyBatchToRows(
          watcherBatch('/fake', {
            upserts: [makeIssue('task-2')],
            created: ['task-2'],
          })
        )
    )
    expect(result.current.data?.map(i => i.id)).toEqual(['task-1', 'task-2'])
  })

  it('a baseline that arrives during the load wins over the loaded rows', async () => {
    let answer!: (value: unknown) => void
    mockBdList.mockReturnValue(new Promise(resolve => (answer = resolve)))
    const { result } = renderHook(() => useBeadList('/fake'), {
      wrapper: makeWrapper(),
    })
    expect(result.current.isLoading).toBe(true)
    act(
      () => void baseline('/fake', [makeIssue('task-1', { title: 'watcher' })])
    )
    // The rows are there before the load answers.
    expect(result.current.isLoading).toBe(false)
    expect(result.current.data?.[0]?.title).toBe('watcher')
    await act(async () => {
      answer({ status: 'ok', data: [makeIssue('task-1', { title: 'older' })] })
      await Promise.resolve()
    })
    await waitFor(() => expect(mockBdList).toHaveBeenCalledTimes(1))
    expect(result.current.data?.[0]?.title).toBe('watcher')
    expect(result.current.error).toBeNull()
  })

  it('asks the watcher for a read instead of loading a list it feeds', async () => {
    baseline('/fake', [makeIssue('task-1')])
    mockWatcherRefresh.mockResolvedValue(true)
    const client = makeClient()
    const { result } = renderHook(() => useBeadList('/fake'), {
      wrapper: makeWrapper(client),
    })
    await waitFor(() =>
      expect(mockWatcherRefresh).toHaveBeenCalledWith('/fake')
    )
    expect(result.current.data).toHaveLength(1)
    // A broad invalidation after a write costs one more read request.
    await act(() => client.invalidateQueries({ queryKey: ['beads'] }))
    expect(mockWatcherRefresh).toHaveBeenCalledTimes(2)
    expect(mockBdList).not.toHaveBeenCalled()
  })

  it('loads the list again when the watcher is gone', async () => {
    baseline('/fake', [makeIssue('task-1')])
    mockWatcherRefresh.mockRejectedValue(new Error('no ipc'))
    mockBdList.mockResolvedValue({ status: 'ok', data: [makeIssue('task-9')] })
    const { result } = renderHook(() => useBeadList('/fake'), {
      wrapper: makeWrapper(),
    })
    await waitFor(() =>
      expect(result.current.data?.map(i => i.id)).toEqual(['task-9'])
    )
    mockWatcherRefresh.mockResolvedValue(false)
    expect(await loadWorkspaceRows('/fake')).toBe(1)
    expect(mockBdList).toHaveBeenCalledTimes(2)
  })

  it('reloads on invalidation without a watcher', async () => {
    mockBdList.mockResolvedValue({ status: 'ok', data: [makeIssue('task-1')] })
    const client = makeClient()
    const { result } = renderHook(() => useBeadList('/fake'), {
      wrapper: makeWrapper(client),
    })
    await waitFor(() => expect(result.current.data).toHaveLength(1))
    mockBdList.mockResolvedValue({
      status: 'ok',
      data: [makeIssue('task-1'), makeIssue('task-2')],
    })
    await act(() => client.invalidateQueries({ queryKey: ['beads'] }))
    expect(result.current.data).toHaveLength(2)
    expect(mockWatcherRefresh).not.toHaveBeenCalled()
  })

  it('queryFn throws a defensive error when invoked with cwd === null', async () => {
    // `enabled: cwd !== null` keeps the loader from running while no
    // workspace is selected; the loader itself still refuses, before
    // any IPC call.
    await expect(loadWorkspaceRows(null)).rejects.toThrow(
      'useBeadList: cwd is null'
    )
    expect(mockBdList).not.toHaveBeenCalled()
  })
})
