import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { StoreMaintenance } from './StoreMaintenance'
import { useStoreHintStore } from '@/store/store-hint-store'
import { useUIStore } from '@/store/ui-store'
import { useWorkspaceStore } from '@/store/workspace-store'

const { mockSize, mockGc, mockToast } = vi.hoisted(() => ({
  mockSize: vi.fn(),
  mockGc: vi.fn(),
  mockToast: { success: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { bdStoreSize: mockSize, bdGc: mockGc },
}))

vi.mock('sonner', () => ({ toast: mockToast }))

beforeEach(() => {
  vi.clearAllMocks()
  mockSize.mockResolvedValue({ status: 'ok', data: { sizeMb: 146.2 } })
})

describe('StoreMaintenance', () => {
  it('shows nothing for server workspaces', async () => {
    mockSize.mockResolvedValue({ status: 'ok', data: { sizeMb: null } })
    render(<StoreMaintenance cwd="/r" />)
    await waitFor(() => expect(mockSize).toHaveBeenCalledWith('/r'))
    expect(screen.queryByTestId('diagnostics-store')).toBeNull()
  })

  it('cleans up only after the warning and a second click', async () => {
    mockGc.mockResolvedValue({
      status: 'ok',
      data: { beforeMb: 146.2, afterMb: 2.8 },
    })
    useStoreHintStore.getState().dismiss('/r', 146.2)
    render(<StoreMaintenance cwd="/r" />)
    expect(await screen.findByTestId('diagnostics-store')).toHaveTextContent(
      '146.2 MB'
    )
    fireEvent.click(screen.getByTestId('diagnostics-store-clean'))
    expect(screen.getByTestId('diagnostics-store')).toHaveTextContent(
      'older than 30 days'
    )
    fireEvent.click(screen.getByTestId('diagnostics-store-cancel'))
    expect(mockGc).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('diagnostics-store-clean'))
    fireEvent.click(screen.getByTestId('diagnostics-store-confirm'))
    await waitFor(() => expect(mockGc).toHaveBeenCalledWith('/r'))
    await waitFor(() =>
      expect(mockToast.success).toHaveBeenCalledWith(
        'Store cleaned up: 146.2 MB → 2.8 MB'
      )
    )
    await waitFor(() => expect(mockSize).toHaveBeenCalledTimes(2))
    expect(useStoreHintStore.getState().dismissedAtMb).toEqual({})
  })

  it('leads to the backup view before cleaning up', async () => {
    useUIStore.getState().setDiagnosticsOpen(true)
    render(<StoreMaintenance cwd="/r" />)
    fireEvent.click(await screen.findByTestId('diagnostics-store-clean'))
    fireEvent.click(screen.getByTestId('diagnostics-store-backup'))
    expect(useUIStore.getState().diagnosticsOpen).toBe(false)
    expect(useWorkspaceStore.getState().activeView).toBe('safety')
    expect(mockGc).not.toHaveBeenCalled()
  })

  it('reports a failed clean-up', async () => {
    mockGc.mockResolvedValue({
      status: 'error',
      error: { type: 'NonZeroExit', code: 1, stderr: 'locked', stdout: '' },
    })
    render(<StoreMaintenance cwd="/r" />)
    fireEvent.click(await screen.findByTestId('diagnostics-store-clean'))
    fireEvent.click(screen.getByTestId('diagnostics-store-confirm'))
    await waitFor(() => expect(mockToast.error).toHaveBeenCalled())
  })
})
