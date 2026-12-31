import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useUIStore } from '@/store/ui-store'
import { useWorkspaceStore } from '@/store/workspace-store'
import type { CommandContext } from './types'
import { workspaceCommands } from './workspace-commands'

const { mockActions } = vi.hoisted(() => ({
  mockActions: { pickWorkspaceFolder: vi.fn(), closeWorkspace: vi.fn() },
}))

vi.mock('@/lib/workspace-actions', () => mockActions)

const command = (id: string) => {
  const found = workspaceCommands.find(c => c.id === id)
  if (!found) throw new Error(`missing ${id}`)
  return found
}

const context: CommandContext = {
  openPreferences: vi.fn(),
  showToast: vi.fn(),
}

describe('workspace commands', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useWorkspaceStore.setState({ repoPath: '/repo' })
    useUIStore.setState({ workspaceSwitcherOpen: false })
  })

  it('opens the folder picker', async () => {
    mockActions.pickWorkspaceFolder.mockResolvedValue('/other')
    await command('workspace-open-folder').execute(context)
    expect(mockActions.pickWorkspaceFolder).toHaveBeenCalledTimes(1)
    expect(context.showToast).not.toHaveBeenCalled()
  })

  it('shows a toast when the folder picker fails', async () => {
    mockActions.pickWorkspaceFolder.mockRejectedValue(new Error('denied'))
    await command('workspace-open-folder').execute(context)
    expect(context.showToast).toHaveBeenCalledWith(
      expect.stringContaining('denied'),
      'error'
    )
  })

  it('is always available to open a folder, even without a workspace', () => {
    useWorkspaceStore.setState({ repoPath: null })
    const isAvailable = command('workspace-open-folder').isAvailable
    expect(isAvailable === undefined || isAvailable(context)).toBe(true)
  })

  it('opens the switcher dropdown', async () => {
    await command('workspace-switch').execute(context)
    expect(useUIStore.getState().workspaceSwitcherOpen).toBe(true)
  })

  it('closes the workspace', async () => {
    await command('workspace-close').execute(context)
    expect(mockActions.closeWorkspace).toHaveBeenCalledTimes(1)
  })

  it('hides switch and close when no workspace is open', () => {
    useWorkspaceStore.setState({ repoPath: null })
    expect(command('workspace-switch').isAvailable?.(context)).toBe(false)
    expect(command('workspace-close').isAvailable?.(context)).toBe(false)
    useWorkspaceStore.setState({ repoPath: '/repo' })
    expect(command('workspace-switch').isAvailable?.(context)).toBe(true)
    expect(command('workspace-close').isAvailable?.(context)).toBe(true)
  })

  it('puts every command in the workspace group', () => {
    expect(workspaceCommands.every(c => c.group === 'workspace')).toBe(true)
  })
})
