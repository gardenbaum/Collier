import { describe, it, expect, vi, beforeEach } from 'vitest'
import { queryClient } from '@/lib/query-client'
import { useSyncStore } from '@/store/sync-store'
import { useWorkspaceStore } from '@/store/workspace-store'
import type { CommandContext } from './types'
import { syncCommands } from './sync-commands'

const { mockCommands } = vi.hoisted(() => ({
  mockCommands: { bdSyncRemotes: vi.fn(), bdSyncRun: vi.fn() },
}))

vi.mock('@/lib/tauri-bindings', () => ({ commands: mockCommands }))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), warning: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

const command = (id: string) => {
  const found = syncCommands.find(c => c.id === id)
  if (!found) throw new Error(`missing ${id}`)
  return found
}

const context: CommandContext = {
  openPreferences: vi.fn(),
  showToast: vi.fn(),
}

describe('sync commands', () => {
  beforeEach(() => {
    queryClient.clear()
    mockCommands.bdSyncRemotes.mockReset()
    mockCommands.bdSyncRun.mockReset()
    vi.mocked(context.showToast).mockReset()
    useSyncStore.setState({ running: {}, last: {} })
    useWorkspaceStore.setState({ repoPath: '/repo' })
    mockCommands.bdSyncRun.mockResolvedValue({
      status: 'ok',
      data: { outcome: 'ok', conflicts: [], message: '' },
    })
  })

  it('are available only with an open workspace', () => {
    expect(command('sync-now').isAvailable?.(context)).toBe(true)
    useWorkspaceStore.setState({ repoPath: null })
    expect(command('sync-now').isAvailable?.(context)).toBe(false)
  })

  it.each([
    ['sync-now', 'sync'],
    ['sync-pull', 'pull'],
    ['sync-push', 'push'],
  ])('%s runs %s against the default remote', async (id, action) => {
    mockCommands.bdSyncRemotes.mockResolvedValue({
      status: 'ok',
      data: [
        { name: 'mini', url: 'file:///m', kind: 'local_folder' },
        { name: 'origin', url: 'https://d/x', kind: 'dolt_server' },
      ],
    })
    await command(id).execute(context)
    expect(mockCommands.bdSyncRun).toHaveBeenCalledWith(
      '/repo',
      action,
      'origin'
    )
  })

  it('says so when there is no remote', async () => {
    mockCommands.bdSyncRemotes.mockResolvedValue({ status: 'ok', data: [] })
    await command('sync-now').execute(context)
    expect(mockCommands.bdSyncRun).not.toHaveBeenCalled()
    expect(context.showToast).toHaveBeenCalledWith(
      'This workspace has no Dolt remote to sync with',
      'info'
    )
  })
})
