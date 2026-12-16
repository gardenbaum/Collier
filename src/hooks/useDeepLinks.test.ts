import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { listen } from '@tauri-apps/api/event'
import { useDeepLinks } from './useDeepLinks'
import { useWorkspaceStore } from '@/store/workspace-store'

const { mockTake, mockOpen, mockLogger } = vi.hoisted(() => ({
  mockTake: vi.fn(),
  mockOpen: vi.fn(),
  mockLogger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { takePendingDeepLink: mockTake },
}))
vi.mock('@/lib/deep-link', () => ({ openDeepLinkTarget: mockOpen }))
vi.mock('@/lib/logger', () => ({ logger: mockLogger }))

const mockListen = vi.mocked(listen)

describe('useDeepLinks', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockOpen.mockResolvedValue(true)
    useWorkspaceStore.setState({ repoPath: '/a', selectedIssueId: null })
  })

  it('listens before it takes the pending link', async () => {
    const order: string[] = []
    mockListen.mockImplementationOnce(() => {
      order.push('listen')
      return Promise.resolve(() => undefined)
    })
    mockTake.mockImplementation(() => {
      order.push('take')
      return Promise.resolve(null)
    })
    renderHook(() => useDeepLinks())
    await waitFor(() => expect(order).toEqual(['listen', 'take']))
    expect(mockOpen).not.toHaveBeenCalled()
  })

  it('opens a link that arrived before mount', async () => {
    const target = { issue_id: 't-1', repo: '/b' }
    mockTake.mockResolvedValue(target)
    renderHook(() => useDeepLinks())
    await waitFor(() => expect(mockOpen).toHaveBeenCalledWith(target))
  })

  it('opens the link of every deep-link event and unlistens on unmount', async () => {
    const unlisten = vi.fn()
    let handler: (() => void) | undefined
    mockListen.mockImplementationOnce((_name, fn) => {
      handler = fn as () => void
      return Promise.resolve(unlisten)
    })
    mockTake
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ issue_id: 't-2' })
    const { unmount } = renderHook(() => useDeepLinks())
    await waitFor(() => expect(handler).toBeDefined())
    expect(mockListen).toHaveBeenCalledWith('deep-link', expect.any(Function))
    handler?.()
    await waitFor(() =>
      expect(mockOpen).toHaveBeenCalledWith({ issue_id: 't-2' })
    )
    unmount()
    expect(unlisten).toHaveBeenCalled()
  })

  it('opens a waiting link once a workspace is open', async () => {
    useWorkspaceStore.setState({ repoPath: null })
    mockOpen.mockResolvedValue(false)
    mockTake.mockResolvedValueOnce({ issue_id: 't-3' })
    renderHook(() => useDeepLinks())
    await waitFor(() => expect(mockOpen).toHaveBeenCalled())
    expect(useWorkspaceStore.getState().selectedIssueId).toBeNull()
    act(() => useWorkspaceStore.setState({ repoPath: '/a' }))
    await waitFor(() =>
      expect(useWorkspaceStore.getState().selectedIssueId).toBe('t-3')
    )
  })

  it('leaves the link parked when unmounted before listen resolves', async () => {
    const unlisten = vi.fn()
    let resolveListen!: (fn: () => void) => void
    mockListen.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveListen = resolve
        })
    )
    const { unmount } = renderHook(() => useDeepLinks())
    unmount()
    resolveListen(unlisten)
    await waitFor(() => expect(unlisten).toHaveBeenCalled())
    expect(mockTake).not.toHaveBeenCalled()
  })

  it('drops a link that resolves after unmount', async () => {
    let resolveTake!: (v: unknown) => void
    mockTake.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveTake = resolve
        })
    )
    const { unmount } = renderHook(() => useDeepLinks())
    await waitFor(() => expect(mockTake).toHaveBeenCalled())
    unmount()
    resolveTake({ issue_id: 't-4' })
    await Promise.resolve()
    expect(mockOpen).not.toHaveBeenCalled()
  })

  it('logs when the pending link or the listener fails', async () => {
    mockTake.mockRejectedValue(new Error('ipc'))
    mockListen.mockRejectedValueOnce(new Error('no event bus'))
    renderHook(() => useDeepLinks())
    await waitFor(() => {
      expect(mockLogger.warn).toHaveBeenCalled()
      expect(mockLogger.error).toHaveBeenCalled()
    })
  })
})
