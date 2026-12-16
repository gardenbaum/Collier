import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { listen } from '@tauri-apps/api/event'
import { useDeepLinks } from './useDeepLinks'
import { useWorkspaceStore } from '@/store/workspace-store'

const { mockTake, mockLogger } = vi.hoisted(() => ({
  mockTake: vi.fn(),
  mockLogger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { takePendingDeepLink: mockTake },
}))
vi.mock('@/lib/logger', () => ({ logger: mockLogger }))

const mockListen = vi.mocked(listen)

describe('useDeepLinks', () => {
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
  })

  beforeEach(() => {
    vi.clearAllMocks()
    useWorkspaceStore.setState({ selectedIssueId: null })
  })

  it('opens the issue of a link that arrived before mount', async () => {
    mockTake.mockResolvedValue('t-1')
    renderHook(() => useDeepLinks())
    await waitFor(() =>
      expect(useWorkspaceStore.getState().selectedIssueId).toBe('t-1')
    )
  })

  it('does nothing without a pending link', async () => {
    mockTake.mockResolvedValue(null)
    renderHook(() => useDeepLinks())
    await waitFor(() => expect(mockTake).toHaveBeenCalled())
    expect(useWorkspaceStore.getState().selectedIssueId).toBeNull()
  })

  it('opens the issue on every deep-link event and unlistens on unmount', async () => {
    const unlisten = vi.fn()
    let handler: (() => void) | undefined
    mockListen.mockImplementationOnce((_name, fn) => {
      handler = fn as () => void
      return Promise.resolve(unlisten)
    })
    mockTake.mockResolvedValueOnce(null).mockResolvedValueOnce('t-2')
    const { unmount } = renderHook(() => useDeepLinks())
    await waitFor(() => expect(handler).toBeDefined())
    expect(mockListen).toHaveBeenCalledWith('deep-link', expect.any(Function))
    handler?.()
    await waitFor(() =>
      expect(useWorkspaceStore.getState().selectedIssueId).toBe('t-2')
    )
    unmount()
    expect(unlisten).toHaveBeenCalled()
  })

  it('unlistens right away when unmounted before listen resolves', async () => {
    const unlisten = vi.fn()
    let resolveListen!: (fn: () => void) => void
    mockListen.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveListen = resolve
        })
    )
    mockTake.mockResolvedValue(null)
    const { unmount } = renderHook(() => useDeepLinks())
    unmount()
    resolveListen(unlisten)
    await waitFor(() => expect(unlisten).toHaveBeenCalled())
    expect(mockTake).not.toHaveBeenCalled()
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
