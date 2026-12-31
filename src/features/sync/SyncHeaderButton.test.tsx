import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { screen, waitFor, fireEvent } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { useSyncStore } from '@/store/sync-store'
import { useWorkspaceStore } from '@/store/workspace-store'
import { registerCommands } from '@/lib/commands'
import { syncCommands } from '@/lib/commands/sync-commands'
import { queryClient } from '@/lib/query-client'
import { SyncHeaderButton } from './SyncHeaderButton'

const { mockCommands } = vi.hoisted(() => ({
  mockCommands: { bdSyncRemotes: vi.fn(), bdSyncRun: vi.fn() },
}))

vi.mock('@/lib/tauri-bindings', () => ({ commands: mockCommands }))

describe('SyncHeaderButton', () => {
  beforeAll(() => {
    registerCommands(syncCommands)
  })

  beforeEach(() => {
    queryClient.clear()
    mockCommands.bdSyncRemotes.mockReset()
    mockCommands.bdSyncRun.mockReset()
    useSyncStore.setState({ running: {}, last: {} })
    useWorkspaceStore.setState({ activeView: 'list', repoPath: '/repo' })
  })

  it('renders nothing without a Dolt remote', async () => {
    mockCommands.bdSyncRemotes.mockResolvedValue({ status: 'ok', data: [] })
    render(<SyncHeaderButton cwd="/repo" />)
    await waitFor(() => {
      expect(mockCommands.bdSyncRemotes).toHaveBeenCalledWith('/repo')
    })
    expect(screen.queryByTestId('header-sync')).toBeNull()
  })

  it('syncs the default remote and spins while running', async () => {
    mockCommands.bdSyncRemotes.mockResolvedValue({
      status: 'ok',
      data: [
        { name: 'backup', url: 'file:///b', kind: 'local_folder' },
        { name: 'origin', url: 'https://d/x', kind: 'dolt_server' },
      ],
    })
    let resolve: (v: unknown) => void = () => undefined
    mockCommands.bdSyncRun.mockReturnValue(new Promise(r => (resolve = r)))

    render(<SyncHeaderButton cwd="/repo" />)
    const button = await screen.findByTestId('header-sync')
    expect(button.textContent).toBe('Sync')

    fireEvent.click(button)
    await waitFor(() => {
      expect(mockCommands.bdSyncRun).toHaveBeenCalledWith(
        '/repo',
        'sync',
        'origin'
      )
    })
    await waitFor(() => {
      expect(button.dataset.state).toBe('running')
    })
    expect(button).toBeDisabled()

    resolve({
      status: 'ok',
      data: { outcome: 'ok', conflicts: [], message: '' },
    })
    await waitFor(() => {
      expect(button.dataset.state).toBe('idle')
    })
  })

  it('after a conflict it opens the sync view instead of syncing', async () => {
    mockCommands.bdSyncRemotes.mockResolvedValue({
      status: 'ok',
      data: [{ name: 'origin', url: 'https://d/x', kind: 'dolt_server' }],
    })
    useSyncStore.setState({
      last: {
        '/repo': {
          action: 'sync',
          remote: 'origin',
          outcome: 'conflict',
          message: '',
          at: Date.now(),
        },
      },
    })

    render(<SyncHeaderButton cwd="/repo" />)
    const button = await screen.findByTestId('header-sync')
    expect(button.dataset.state).toBe('conflict')

    fireEvent.click(button)
    expect(useWorkspaceStore.getState().activeView).toBe('sync')
    expect(mockCommands.bdSyncRun).not.toHaveBeenCalled()
  })
})
