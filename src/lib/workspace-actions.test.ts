import { describe, it, expect, vi, beforeEach } from 'vitest'
import { queryClient } from '@/lib/query-client'
import { useWorkspaceStore } from '@/store/workspace-store'
import {
  closeWorkspace,
  openWorkspace,
  pickWorkspaceFolder,
} from './workspace-actions'

const { mockCommands, mockOpenDialog, mockLogger } = vi.hoisted(() => ({
  mockCommands: { addRecentRepo: vi.fn() },
  mockOpenDialog: vi.fn(),
  mockLogger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock('@/lib/tauri-bindings', () => ({ commands: mockCommands }))
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: mockOpenDialog }))
vi.mock('@/lib/logger', () => ({ logger: mockLogger }))

describe('workspace actions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useWorkspaceStore.setState({
      repoPath: '/repo/a',
      selectedIssueId: 'a-1',
      selectedRowId: 'a-2',
    })
    mockCommands.addRecentRepo.mockResolvedValue({ status: 'ok', data: null })
  })

  describe('openWorkspace', () => {
    it('switches the active workspace and records it as recent', async () => {
      await openWorkspace('/repo/b')

      const state = useWorkspaceStore.getState()
      expect(state.repoPath).toBe('/repo/b')
      expect(state.selectedIssueId).toBeNull()
      expect(state.selectedRowId).toBeNull()
      expect(mockCommands.addRecentRepo).toHaveBeenCalledWith('/repo/b')
    })

    it('refreshes the switcher list so the new workspace shows up', async () => {
      const spy = vi.spyOn(queryClient, 'invalidateQueries')
      await openWorkspace('/repo/b')
      expect(spy).toHaveBeenCalledWith({ queryKey: ['workspace-list'] })
      spy.mockRestore()
    })

    it('still switches when recording the recent repo fails', async () => {
      mockCommands.addRecentRepo.mockResolvedValue({
        status: 'error',
        error: 'disk full',
      })
      await openWorkspace('/repo/b')
      expect(useWorkspaceStore.getState().repoPath).toBe('/repo/b')
      expect(mockLogger.warn).toHaveBeenCalledWith('addRecentRepo failed', {
        error: 'disk full',
      })
    })

    it('ignores an empty path', async () => {
      await openWorkspace('')
      expect(useWorkspaceStore.getState().repoPath).toBe('/repo/a')
      expect(mockCommands.addRecentRepo).not.toHaveBeenCalled()
    })

    it('opens a workspace from the start screen (no active repo)', async () => {
      useWorkspaceStore.setState({ repoPath: null })
      await openWorkspace('/repo/b')
      expect(useWorkspaceStore.getState().repoPath).toBe('/repo/b')
    })
  })

  describe('pickWorkspaceFolder', () => {
    it('opens the picked folder', async () => {
      mockOpenDialog.mockResolvedValue('/repo/picked')
      await expect(pickWorkspaceFolder()).resolves.toBe('/repo/picked')
      expect(mockOpenDialog).toHaveBeenCalledWith({
        directory: true,
        multiple: false,
      })
      expect(useWorkspaceStore.getState().repoPath).toBe('/repo/picked')
      expect(mockCommands.addRecentRepo).toHaveBeenCalledWith('/repo/picked')
    })

    it('keeps the current workspace when the picker is cancelled', async () => {
      mockOpenDialog.mockResolvedValue(null)
      await expect(pickWorkspaceFolder()).resolves.toBeNull()
      expect(useWorkspaceStore.getState().repoPath).toBe('/repo/a')
      expect(mockCommands.addRecentRepo).not.toHaveBeenCalled()
    })

    it('opens only one picker at a time', async () => {
      let resolvePicker: (value: string) => void = () => undefined
      mockOpenDialog.mockReturnValue(
        new Promise<string>(resolve => {
          resolvePicker = resolve
        })
      )
      const first = pickWorkspaceFolder()
      await expect(pickWorkspaceFolder()).resolves.toBeNull()
      resolvePicker('/repo/once')
      await expect(first).resolves.toBe('/repo/once')
      expect(mockOpenDialog).toHaveBeenCalledTimes(1)
    })

    it('allows a new picker after the previous one failed', async () => {
      mockOpenDialog.mockRejectedValueOnce(new Error('boom'))
      await expect(pickWorkspaceFolder()).rejects.toThrow('boom')
      mockOpenDialog.mockResolvedValue('/repo/again')
      await expect(pickWorkspaceFolder()).resolves.toBe('/repo/again')
    })
  })

  describe('closeWorkspace', () => {
    it('clears the active workspace so the start screen shows', () => {
      closeWorkspace()
      expect(useWorkspaceStore.getState().repoPath).toBeNull()
    })
  })
})
