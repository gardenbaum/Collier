import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import type React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useSyncStore } from '@/store/sync-store'
import { autoSyncIntervalMs, useAutoSync } from './use-remote-sync'

const { mockCommands } = vi.hoisted(() => ({
  mockCommands: {
    bdSyncRemotes: vi.fn(),
    bdSyncRun: vi.fn(),
    loadPreferences: vi.fn(),
  },
}))

vi.mock('@/lib/tauri-bindings', () => ({ commands: mockCommands }))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), warning: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

function wrapper({ children }: { children: React.ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

function prefs(minutes: number | null) {
  mockCommands.loadPreferences.mockResolvedValue({
    status: 'ok',
    data: { theme: 'system', recent_repos: [], auto_sync_minutes: minutes },
  })
}

describe('autoSyncIntervalMs', () => {
  it('maps minutes to ms and treats 0 / null as off', () => {
    expect(autoSyncIntervalMs(5)).toBe(300_000)
    expect(autoSyncIntervalMs(0)).toBeNull()
    expect(autoSyncIntervalMs(null)).toBeNull()
    expect(autoSyncIntervalMs(undefined)).toBeNull()
  })
})

describe('useAutoSync', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    Object.values(mockCommands).forEach(fn => fn.mockReset())
    useSyncStore.setState({ running: {}, last: {} })
    mockCommands.bdSyncRemotes.mockResolvedValue({
      status: 'ok',
      data: [{ name: 'origin', url: 'https://d/x', kind: 'dolt_server' }],
    })
    mockCommands.bdSyncRun.mockResolvedValue({
      status: 'ok',
      data: { outcome: 'ok', conflicts: [], message: '' },
    })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('syncs the default remote on every interval tick', async () => {
    prefs(1)
    renderHook(() => useAutoSync('/repo'), { wrapper })
    await waitFor(() => {
      expect(mockCommands.bdSyncRemotes).toHaveBeenCalled()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
    })
    await waitFor(() => {
      expect(mockCommands.bdSyncRun).toHaveBeenCalledWith(
        '/repo',
        'sync',
        'origin'
      )
    })
  })

  it('does nothing when auto-sync is off', async () => {
    prefs(null)
    renderHook(() => useAutoSync('/repo'), { wrapper })
    await waitFor(() => {
      expect(mockCommands.bdSyncRemotes).toHaveBeenCalled()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10 * 60_000)
    })
    expect(mockCommands.bdSyncRun).not.toHaveBeenCalled()
  })

  it('does nothing without a remote', async () => {
    prefs(1)
    mockCommands.bdSyncRemotes.mockResolvedValue({ status: 'ok', data: [] })
    renderHook(() => useAutoSync('/repo'), { wrapper })
    await waitFor(() => {
      expect(mockCommands.bdSyncRemotes).toHaveBeenCalled()
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000)
    })
    expect(mockCommands.bdSyncRun).not.toHaveBeenCalled()
  })
})
