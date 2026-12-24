/**
 * useFilteredIssues and the Gate type filter (Collier-5cn): the
 * separate gate query keeps its data after the filter is switched
 * off, so the gates must only be merged while the filter selects
 * them, and a late gate answer must not reach a reset list.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import type { Issue } from '@/lib/bindings'
import { useFilteredIssues } from './useFilteredIssues'
import {
  resetIssueFilterStoreForTests,
  useIssueFilterStore,
} from '@/store/issue-filter-store'

const { mockBdList } = vi.hoisted(() => ({ mockBdList: vi.fn() }))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { bdList: mockBdList },
}))

function issue(id: string, issueType: string): Issue {
  return {
    id,
    title: id,
    status: 'open',
    priority: 2,
    issue_type: issueType,
    labels: [],
  } as unknown as Issue
}

const NORMAL = [issue('c-1', 'task'), issue('c-2', 'bug')]
const GATE = issue('c-g', 'gate')

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(r => {
    resolve = r
  })
  return { promise, resolve }
}

function wrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }
}

const ids = (issues: Issue[]) => issues.map(i => i.id).sort()

describe('useFilteredIssues with the Gate filter', () => {
  let client: QueryClient
  beforeEach(() => {
    resetIssueFilterStoreForTests()
    mockBdList.mockReset()
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  })

  it('counts 2 → 1 → 2 for All → Gate → All with a warm gate cache', async () => {
    mockBdList.mockImplementation(
      (_cwd: string, filters: { issueType?: string[] }) =>
        Promise.resolve({
          status: 'ok',
          data: filters.issueType?.includes('gate') ? [GATE] : NORMAL,
        })
    )
    const { result } = renderHook(() => useFilteredIssues('/repo'), {
      wrapper: wrapper(client),
    })
    await waitFor(() => expect(result.current.issues).toHaveLength(2))
    expect(result.current.gates).toBeNull()

    act(() => useIssueFilterStore.getState().toggleType('gate'))
    await waitFor(() => expect(ids(result.current.issues)).toEqual(['c-g']))
    expect(result.current.gates?.isError).toBe(false)

    act(() => useIssueFilterStore.getState().toggleType('gate'))
    // The gate query still holds [GATE] in its cache.
    expect(ids(result.current.issues)).toEqual(['c-1', 'c-2'])
    expect(result.current.gates).toBeNull()
    // Plain filter changes never call bd again: one dataset read and
    // one gate read.
    expect(mockBdList).toHaveBeenCalledTimes(2)
  })

  it('ignores a gate answer that arrives after the filter was reset', async () => {
    const late = deferred<{ status: 'ok'; data: Issue[] }>()
    mockBdList.mockImplementation(
      (_cwd: string, filters: { issueType?: string[] }) =>
        filters.issueType?.includes('gate')
          ? late.promise
          : Promise.resolve({ status: 'ok', data: NORMAL })
    )
    const { result } = renderHook(() => useFilteredIssues('/repo'), {
      wrapper: wrapper(client),
    })
    await waitFor(() => expect(result.current.issues).toHaveLength(2))
    act(() => useIssueFilterStore.getState().toggleType('gate'))
    await waitFor(() => expect(result.current.gates?.isLoading).toBe(true))
    act(() => useIssueFilterStore.getState().toggleType('gate'))
    await act(async () => {
      late.resolve({ status: 'ok', data: [GATE] })
      await late.promise
    })
    expect(ids(result.current.issues)).toEqual(['c-1', 'c-2'])
  })

  it('keeps ids unique when a gate is also in the dataset', async () => {
    mockBdList.mockImplementation(
      (_cwd: string, filters: { issueType?: string[] }) =>
        Promise.resolve({
          status: 'ok',
          data: filters.issueType?.includes('gate')
            ? [GATE]
            : [...NORMAL, GATE],
        })
    )
    const { result } = renderHook(() => useFilteredIssues('/repo'), {
      wrapper: wrapper(client),
    })
    act(() => {
      useIssueFilterStore.getState().toggleType('gate')
      useIssueFilterStore.getState().toggleType('task')
    })
    await waitFor(() =>
      expect(ids(result.current.issues)).toEqual(['c-1', 'c-g'])
    )
  })

  it('reports a failed gate read instead of showing no gates', async () => {
    mockBdList.mockImplementation(
      (_cwd: string, filters: { issueType?: string[] }) =>
        filters.issueType?.includes('gate')
          ? Promise.resolve({
              status: 'error',
              error: { type: 'Timeout', seconds: 2 },
            })
          : Promise.resolve({ status: 'ok', data: NORMAL })
    )
    const { result } = renderHook(() => useFilteredIssues('/repo'), {
      wrapper: wrapper(client),
    })
    act(() => useIssueFilterStore.getState().toggleType('gate'))
    await waitFor(() => expect(result.current.gates?.isError).toBe(true))
    expect(result.current.issues).toEqual([])
  })
})

describe('useFilteredIssues and state-change events', () => {
  beforeEach(() => {
    resetIssueFilterStoreForTests()
    mockBdList.mockReset()
  })

  it('hides event records unless the Type filter asks for them', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    mockBdList.mockResolvedValue({
      status: 'ok',
      data: [...NORMAL, issue('c-1.1', 'event')],
    })
    const { result } = renderHook(() => useFilteredIssues('/repo'), {
      wrapper: wrapper(client),
    })
    await waitFor(() =>
      expect(ids(result.current.issues)).toEqual(['c-1', 'c-2'])
    )
    act(() => useIssueFilterStore.getState().toggleType('event'))
    expect(ids(result.current.issues)).toEqual(['c-1.1'])
  })
})
