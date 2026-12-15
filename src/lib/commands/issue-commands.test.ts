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

describe('drawer commands (Collier-0c0)', () => {
  beforeEach(() => {
    initializeCommandSystem()
    useUIStore.setState({
      createIssueOpen: false,
      createIssueParent: null,
      issueActionRequest: null,
    })
    useWorkspaceStore.setState({
      repoPath: '/fake/repo',
      selectedIssueId: null,
    })
  })

  it.each([
    ['claim-issue', 'claim'],
    ['close-issue', 'close'],
    ['delete-issue', 'delete'],
    ['edit-issue-labels', 'labels'],
  ] as const)('%s asks the drawer to %s the open issue', async (id, kind) => {
    useWorkspaceStore.setState({ selectedIssueId: 'beads-1' })

    const result = await executeCommand(id, ctx)

    expect(result.success).toBe(true)
    expect(useUIStore.getState().issueActionRequest).toMatchObject({
      kind,
      issueId: 'beads-1',
    })
  })

  it('is unavailable without an open issue', async () => {
    const result = await executeCommand('close-issue', ctx)

    expect(result.success).toBe(false)
    expect(useUIStore.getState().issueActionRequest).toBeNull()
  })

  it('opens the drawer for an explicit target', async () => {
    await executeCommand('delete-issue', ctx, { issueId: 'beads-9' })

    expect(useWorkspaceStore.getState().selectedIssueId).toBe('beads-9')
    expect(useUIStore.getState().issueActionRequest?.issueId).toBe('beads-9')
  })

  it('create-child-issue preselects the parent', async () => {
    await executeCommand('create-child-issue', ctx, { parentId: 'epic-1' })

    expect(useUIStore.getState().createIssueOpen).toBe(true)
    expect(useUIStore.getState().createIssueParent).toBe('epic-1')
  })

  it('create-child-issue defaults to the open issue', async () => {
    useWorkspaceStore.setState({ selectedIssueId: 'beads-1' })

    await executeCommand('create-child-issue', ctx)

    expect(useUIStore.getState().createIssueParent).toBe('beads-1')
  })
})
