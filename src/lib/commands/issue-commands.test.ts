/**
 * Tests for the issue command group.
 *
 * Collier-k7h: the page-header "New issue" button called
 * `executeCommand('create-issue')`, but no command with that id was
 * registered, so the click only produced a "Command not found" toast.
 * These tests go through the real `initializeCommandSystem()` and the
 * real registry, so they fail again if the command is dropped.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { initializeCommandSystem } from './index'
import { executeCommand, getAllCommands } from './registry'
import type { CommandContext } from './types'
import { useUIStore } from '@/store/ui-store'
import { useWorkspaceStore } from '@/store/workspace-store'

const ctx: CommandContext = {
  openPreferences: () => {
    void 0
  },
  showToast: () => {
    void 0
  },
}

describe('create-issue command', () => {
  beforeEach(() => {
    initializeCommandSystem()
    useUIStore.setState({ createIssueOpen: false })
    useWorkspaceStore.setState({ repoPath: '/fake/repo' })
  })

  it('is registered by initializeCommandSystem', () => {
    expect(getAllCommands(ctx).map(c => c.id)).toContain('create-issue')
  })

  it('opens the create-issue dialog', async () => {
    const result = await executeCommand('create-issue', ctx)

    expect(result.success).toBe(true)
    expect(useUIStore.getState().createIssueOpen).toBe(true)
  })

  it('is unavailable without a workspace', async () => {
    useWorkspaceStore.setState({ repoPath: null })

    const result = await executeCommand('create-issue', ctx)

    expect(result.success).toBe(false)
    expect(useUIStore.getState().createIssueOpen).toBe(false)
  })
})
