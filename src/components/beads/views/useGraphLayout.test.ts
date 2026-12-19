import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { Graph } from '@/lib/bindings'
import { useGraphLayout } from './useGraphLayout'

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

/** Stand-in for the layout worker: answers when the test says so. */
class FakeWorker {
  static last: FakeWorker | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onerror: ((event: ErrorEvent) => void) | null = null
  posted: { id: number; graph: Graph }[] = []
  terminated = false
  constructor() {
    FakeWorker.last = this
  }
  postMessage(message: { id: number; graph: Graph }) {
    this.posted.push(message)
  }
  terminate() {
    this.terminated = true
  }
  answer(data: unknown) {
    this.onmessage?.({ data } as MessageEvent)
  }
}

const graph = (n: number): Graph => ({
  nodes: Array.from({ length: n }, (_, i) => ({
    id: `n${i}`,
    title: 't',
    status: 'open',
    priority: 'P2',
    issueType: 'task',
  })),
  edges: [],
})

const layoutOf = (n: number) => ({ nodes: [], edges: [], width: n, height: n })

beforeEach(() => {
  vi.stubGlobal('Worker', FakeWorker)
})
afterEach(() => {
  vi.unstubAllGlobals()
  FakeWorker.last = null
})

describe('useGraphLayout', () => {
  it('lays out in the worker and ignores superseded answers', () => {
    const first = graph(1)
    const second = graph(2)
    const { result, rerender, unmount } = renderHook(
      ({ g }) => useGraphLayout(g),
      { initialProps: { g: first as Graph | null } }
    )
    const worker = FakeWorker.last as FakeWorker
    expect(result.current).toEqual({
      layout: null,
      pending: true,
      failed: false,
    })
    rerender({ g: second })
    expect(worker.posted.map(p => p.id)).toEqual([1, 2])

    act(() => worker.answer({ id: 1, layout: layoutOf(1) }))
    expect(result.current.layout).toBeNull()
    act(() => worker.answer({ id: 2, layout: layoutOf(2) }))
    expect(result.current).toEqual({
      layout: layoutOf(2),
      pending: false,
      failed: false,
    })

    rerender({ g: null })
    expect(result.current).toEqual({
      layout: null,
      pending: false,
      failed: false,
    })
    unmount()
    expect(worker.terminated).toBe(true)
  })

  it('falls back to the main thread (in tests) when the worker fails', async () => {
    const input = graph(2)
    const { result } = renderHook(() => useGraphLayout(input))
    act(() => (FakeWorker.last as FakeWorker).answer({ id: 1, error: 'boom' }))
    await waitFor(() => expect(result.current.layout?.nodes).toHaveLength(2))
    expect(result.current.pending).toBe(false)
  })

  it('falls back to the main thread (in tests) when the worker crashes', async () => {
    const input = graph(1)
    const { result } = renderHook(() => useGraphLayout(input))
    act(() =>
      (FakeWorker.last as FakeWorker).onerror?.({
        message: 'load failed',
      } as ErrorEvent)
    )
    await waitFor(() => expect(result.current.layout?.nodes).toHaveLength(1))
  })
})
