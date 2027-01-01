/**
 * Tests for WorktreeListView — `bd worktree list` rendered read-only.
 *
 * Contract:
 *   - One row per WorktreeEntry, keyed by path; the open workspace
 *     carries `data-current="true"` + `aria-current` and a badge.
 *   - A detached HEAD (branch null) renders "Detached HEAD".
 *   - Known beads states are translated; unknown ones render verbatim.
 *   - Empty / error states replace the list.
 *   - Refresh re-runs the command.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, waitFor, fireEvent } from '@testing-library/react'
import { render } from '@/test/test-utils'
import type { WorktreeEntry } from '@/lib/bindings'
import { WorktreeListView } from './WorktreeListView'

const { mockBdWorktreeList } = vi.hoisted(() => ({
  mockBdWorktreeList: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    bdWorktreeList: mockBdWorktreeList,
  },
}))

function entry(overrides: Partial<WorktreeEntry> & { name: string }) {
  return {
    path: `/repo/${overrides.name}`,
    branch: 'main',
    isMain: false,
    beadsState: 'local',
    isCurrent: false,
    ...overrides,
  } satisfies WorktreeEntry
}

describe('WorktreeListView', () => {
  beforeEach(() => {
    mockBdWorktreeList.mockReset()
  })

  it('renders one row per worktree and marks the open workspace', async () => {
    mockBdWorktreeList.mockResolvedValue({
      status: 'ok',
      data: [
        entry({ name: 'Collier', isMain: true, beadsState: 'shared' }),
        entry({ name: 'Collier-s1', branch: 'fix/theme', isCurrent: true }),
      ],
    })

    render(<WorktreeListView cwd="/repo/Collier-s1" />)

    await waitFor(() => {
      expect(screen.getByTestId('worktree-list')).toBeInTheDocument()
    })
    expect(mockBdWorktreeList).toHaveBeenCalledWith('/repo/Collier-s1')

    const rows = screen.getAllByTestId('worktree-row')
    expect(rows).toHaveLength(2)
    expect(rows[0]?.getAttribute('data-current')).toBe('false')
    expect(rows[1]?.getAttribute('data-current')).toBe('true')
    expect(rows[1]?.getAttribute('aria-current')).toBe('true')
    expect(screen.getAllByTestId('worktree-current')).toHaveLength(1)
    expect(rows[1]?.textContent).toContain('fix/theme')
    expect(rows[1]?.textContent).toContain('/repo/Collier-s1')
    expect(screen.getByTestId('worktree-count').textContent).toBe('2 worktrees')
  })

  it('labels a detached HEAD and translates known beads states', async () => {
    mockBdWorktreeList.mockResolvedValue({
      status: 'ok',
      data: [
        entry({ name: 'main', beadsState: 'shared' }),
        entry({ name: 'detached', branch: null, beadsState: 'redirect' }),
        entry({ name: 'future', beadsState: 'quantum' }),
      ],
    })

    render(<WorktreeListView cwd="/repo/main" />)

    await waitFor(() => {
      expect(screen.getAllByTestId('worktree-row')).toHaveLength(3)
    })
    const branches = screen.getAllByTestId('worktree-branch')
    expect(branches[1]?.textContent).toBe('Detached HEAD')

    const states = screen.getAllByTestId('worktree-beads-state')
    expect(states.map(s => s.textContent)).toEqual([
      'Main beads database',
      'Redirected to main database',
      'quantum',
    ])
  })

  it('shows skeleton rows while bd worktree list runs', () => {
    mockBdWorktreeList.mockReturnValue(new Promise(() => undefined))

    render(<WorktreeListView cwd="/repo" />)

    expect(screen.getByTestId('worktree-loading')).toBeInTheDocument()
    expect(screen.getAllByTestId('loading-row')).toHaveLength(3)
    expect(screen.queryByTestId('worktree-empty')).not.toBeInTheDocument()
  })

  it('renders the empty state when bd lists no worktrees', async () => {
    mockBdWorktreeList.mockResolvedValue({ status: 'ok', data: [] })

    render(<WorktreeListView cwd="/repo" />)

    await waitFor(() => {
      expect(screen.getByTestId('worktree-empty')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('worktree-list')).not.toBeInTheDocument()
    // The command renders as <code>, not as literal markup.
    expect(screen.getByText('git worktree add').tagName).toBe('CODE')
    expect(screen.getByText('git worktree add').closest('p')).toHaveTextContent(
      'Run git worktree add to create one.'
    )
  })

  it('renders the error state with the bd stderr', async () => {
    mockBdWorktreeList.mockResolvedValue({
      status: 'error',
      error: {
        type: 'NonZeroExit',
        code: 1,
        stdout: '',
        stderr: 'Error: not in a git repository',
      },
    })

    render(<WorktreeListView cwd="/not-a-repo" />)

    const alert = await screen.findByTestId('worktree-error', undefined, {
      timeout: 3000,
    })
    screen.getByTestId('worktree-error-retry').click()
    expect(alert.textContent).toContain('Could not list worktrees')
    expect(alert.textContent).toContain('not in a git repository')
    expect(screen.queryByTestId('worktree-list')).not.toBeInTheDocument()
    expect(screen.queryByTestId('worktree-empty')).not.toBeInTheDocument()
  })

  it('refresh re-runs bd worktree list', async () => {
    mockBdWorktreeList
      .mockResolvedValueOnce({ status: 'ok', data: [entry({ name: 'a' })] })
      .mockResolvedValueOnce({
        status: 'ok',
        data: [entry({ name: 'a' }), entry({ name: 'b' })],
      })

    render(<WorktreeListView cwd="/repo/a" />)

    await waitFor(() => {
      expect(screen.getAllByTestId('worktree-row')).toHaveLength(1)
    })
    fireEvent.click(screen.getByTestId('worktree-refresh'))
    await waitFor(() => {
      expect(screen.getAllByTestId('worktree-row')).toHaveLength(2)
    })
    expect(mockBdWorktreeList).toHaveBeenCalledTimes(2)
  })
})
