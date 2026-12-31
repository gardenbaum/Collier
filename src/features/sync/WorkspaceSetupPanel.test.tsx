import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, waitFor, fireEvent } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { WorkspaceSetupPanel } from './WorkspaceSetupPanel'

const { mockCommands } = vi.hoisted(() => ({
  mockCommands: { bdSetupRun: vi.fn(), attachWatchRepo: vi.fn() },
}))

vi.mock('@/lib/tauri-bindings', () => ({ commands: mockCommands }))

describe('WorkspaceSetupPanel', () => {
  beforeEach(() => {
    mockCommands.bdSetupRun.mockReset()
    mockCommands.attachWatchRepo.mockReset()
    mockCommands.attachWatchRepo.mockResolvedValue(undefined)
  })

  it('explains bd’s plan', () => {
    render(
      <WorkspaceSetupPanel
        cwd="/repo"
        plan={{
          action: 'jsonl-import',
          reason: 'Git-tracked issues.jsonl found',
        }}
      />
    )
    expect(screen.getByTestId('workspace-setup-plan').textContent).toBe(
      'Collier will import the issues from the git-tracked .beads/issues.jsonl.'
    )
    expect(screen.getByText('Git-tracked issues.jsonl found')).toBeVisible()
  })

  it('falls back to a generic text for unknown actions', () => {
    render(
      <WorkspaceSetupPanel
        cwd="/repo"
        plan={{ action: 'future', reason: '' }}
      />
    )
    expect(screen.getByTestId('workspace-setup-plan').textContent).toBe(
      'bd will set up the database as described below.'
    )
  })

  it('runs bd bootstrap and re-attaches the watcher', async () => {
    mockCommands.bdSetupRun.mockResolvedValue({
      status: 'ok',
      data: 'Synced database from https://dolt.example/x',
    })
    render(
      <WorkspaceSetupPanel cwd="/repo" plan={{ action: 'sync', reason: '' }} />
    )

    fireEvent.click(screen.getByTestId('workspace-setup-run'))
    await waitFor(() => {
      expect(mockCommands.attachWatchRepo).toHaveBeenCalledWith('/repo')
    })
    expect(mockCommands.bdSetupRun).toHaveBeenCalledWith('/repo')
  })

  it('shows bd’s error and lets the user retry', async () => {
    mockCommands.bdSetupRun.mockResolvedValue({
      status: 'error',
      error: {
        type: 'NonZeroExit',
        code: 1,
        stdout: '',
        stderr: 'authentication required',
      },
    })
    render(
      <WorkspaceSetupPanel cwd="/repo" plan={{ action: 'sync', reason: '' }} />
    )

    fireEvent.click(screen.getByTestId('workspace-setup-run'))
    expect(
      await screen.findByTestId('workspace-setup-error')
    ).toHaveTextContent('authentication required')
    expect(screen.getByTestId('workspace-setup-run')).not.toBeDisabled()
    expect(mockCommands.attachWatchRepo).not.toHaveBeenCalled()
  })
})
