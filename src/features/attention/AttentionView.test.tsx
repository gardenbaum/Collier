import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from '@/test/test-utils'
import { issueRow } from '@/test/issue-rows'
import { AttentionView } from './AttentionView'
import { useWorkspaceStore } from '@/store/workspace-store'
import { useSyncStore } from '@/store/sync-store'

const { mockBdList, mockBdGateList, mockInsights, mockRespond, mockDismiss } =
  vi.hoisted(() => ({
    mockBdList: vi.fn(),
    mockBdGateList: vi.fn(),
    mockInsights: vi.fn(),
    mockRespond: vi.fn(),
    mockDismiss: vi.fn(),
  }))

// The rules run in Rust (`beads/insights.rs`, tested there).
// The thresholds come from the preferences Rust holds (`useRules`).
vi.mock('@/services/preferences', () => ({
  useRules: () => ({
    orphan_hours: 24,
    stale_blocked_days: 7,
    due_soon_hours: 48,
  }),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    bdList: mockBdList,
    bdGateList: mockBdGateList,
    bdAgentInsights: mockInsights,
    bdHumanRespond: mockRespond,
    bdHumanDismiss: mockDismiss,
  },
}))

const stale = (attention: unknown[]) => ({
  status: 'ok',
  data: { revision: 1, attention, agents: [], parallel: [] },
})

const REPO = '/repo'
const longAgo = new Date(Date.now() - 30 * 86_400_000).toISOString()

beforeEach(() => {
  useWorkspaceStore.setState({ repoPath: REPO, activeView: 'attention' })
  useSyncStore.setState({ running: {}, last: {} })
  mockBdList.mockResolvedValue({ status: 'ok', data: [] })
  mockBdGateList.mockResolvedValue({ status: 'ok', data: [] })
  mockInsights.mockResolvedValue(stale([]))
})

describe('AttentionView', () => {
  it('shows the empty state when nothing needs the user', async () => {
    render(<AttentionView cwd={REPO} onOpenIssue={vi.fn()} />)
    expect(await screen.findByTestId('attention-empty')).toBeInTheDocument()
  })

  it('lists a long-blocked issue and opens it on click', async () => {
    mockBdList.mockResolvedValue({
      status: 'ok',
      data: [
        issueRow({
          id: 'c-9',
          title: 'Stuck',
          status: 'blocked',
          priority: 1,
          created_at: longAgo,
          updated_at: longAgo,
        }),
      ],
    })
    mockInsights.mockResolvedValue(
      stale([{ id: 'c-9', kind: 'blocked', hours: 720, days: 30 }])
    )
    const onOpenIssue = vi.fn()
    render(<AttentionView cwd={REPO} onOpenIssue={onOpenIssue} />)

    const row = await screen.findByTestId('attention-item-c-9')
    expect(row).toHaveAttribute('data-kind', 'blocked')
    expect(row).toHaveTextContent(/blocked for 30 days/)
    fireEvent.click(row)
    expect(onOpenIssue).toHaveBeenCalledWith('c-9')
  })

  it('answers and dismisses a question from an agent in place', async () => {
    const user = userEvent.setup()
    mockBdList.mockResolvedValue({
      status: 'ok',
      data: [
        issueRow({ id: 'h-1', title: 'Which provider?', status: 'open' }),
        issueRow({ id: 'h-2', title: 'Old question', status: 'open' }),
      ],
    })
    mockInsights.mockResolvedValue(
      stale([
        { id: 'h-1', kind: 'human', hours: 3, days: 0 },
        { id: 'h-2', kind: 'human', hours: 72, days: 3 },
      ])
    )
    mockRespond.mockResolvedValue({ status: 'ok', data: null })
    mockDismiss.mockResolvedValue({ status: 'ok', data: null })
    render(<AttentionView cwd={REPO} onOpenIssue={vi.fn()} />)

    const row = await screen.findByTestId('attention-item-h-1')
    expect(row).toHaveAttribute('data-kind', 'human')
    expect(row).toHaveTextContent(/question, waiting 3 hours/)
    expect(screen.getByTestId('attention-item-h-2')).toHaveTextContent(
      /waiting 3 days/
    )

    await user.click(screen.getByTestId('human-respond-h-1'))
    expect(screen.getByTestId('human-submit-h-1')).toBeDisabled()
    await user.type(screen.getByTestId('human-text-h-1'), 'Use provider X')
    await user.click(screen.getByTestId('human-submit-h-1'))
    expect(mockRespond).toHaveBeenCalledWith(REPO, 'h-1', 'Use provider X')
    await waitFor(() =>
      expect(screen.queryByTestId('human-form-h-1')).toBeNull()
    )

    await user.click(screen.getByTestId('human-dismiss-h-2'))
    await user.click(screen.getByTestId('human-submit-h-2'))
    expect(mockDismiss).toHaveBeenCalledWith(REPO, 'h-2', null)
  })

  it('lists an overdue issue with its days', async () => {
    mockBdList.mockResolvedValue({
      status: 'ok',
      data: [
        issueRow({
          id: 'c-5',
          title: 'Late',
          status: 'open',
          priority: 1,
          created_at: longAgo,
          due_at: longAgo,
        }),
      ],
    })
    mockInsights.mockResolvedValue(
      stale([{ id: 'c-5', kind: 'overdue', hours: 720, days: 30 }])
    )
    render(<AttentionView cwd={REPO} onOpenIssue={vi.fn()} />)

    const row = await screen.findByTestId('attention-item-c-5')
    expect(row).toHaveAttribute('data-kind', 'overdue')
    expect(row).toHaveTextContent(/Overdue by 30 days/)
  })

  it('lists an orphaned claim after the configured hours', async () => {
    const at = new Date(Date.now() - 30 * 3_600_000).toISOString()
    mockBdList.mockResolvedValue({
      status: 'ok',
      data: [
        issueRow({
          id: 'c-7',
          title: 'Claimed and gone',
          status: 'in_progress',
          priority: 1,
          created_at: at,
          updated_at: at,
        }),
      ],
    })
    mockInsights.mockResolvedValue(
      stale([{ id: 'c-7', kind: 'orphaned', hours: 30, days: 1 }])
    )
    render(<AttentionView cwd={REPO} onOpenIssue={vi.fn()} />)

    const row = await screen.findByTestId('attention-item-c-7')
    // The sidebar's evaluation needs no `bd ready`.
    expect(mockInsights).toHaveBeenCalledWith(
      REPO,
      expect.objectContaining({ readyIds: [] })
    )
    expect(row).toHaveAttribute('data-kind', 'orphaned')
    expect(row).toHaveTextContent(/untouched for 30 hours/)
    expect(screen.getByTestId('attention-view')).toHaveTextContent(
      'untouched for 24+ hours'
    )
  })

  it('surfaces a failed sync and opens the sync view', async () => {
    useSyncStore.setState({
      last: {
        [REPO]: {
          action: 'sync',
          remote: 'origin',
          outcome: 'conflict',
          message: 'conflicting changes',
          at: Date.now(),
        },
      },
    })
    render(<AttentionView cwd={REPO} onOpenIssue={vi.fn()} />)
    fireEvent.click(await screen.findByTestId('attention-item-sync'))
    expect(useWorkspaceStore.getState().activeView).toBe('sync')
  })

  it('reports a load error instead of claiming nothing needs the user', async () => {
    mockBdGateList.mockResolvedValue({
      status: 'error',
      error: { type: 'BdNotInPath' },
    })
    render(<AttentionView cwd={REPO} onOpenIssue={vi.fn()} />)
    expect(await screen.findByTestId('attention-error')).toBeInTheDocument()
    expect(screen.queryByTestId('attention-empty')).toBeNull()
  })

  it('links to the full gate list', async () => {
    render(<AttentionView cwd={REPO} onOpenIssue={vi.fn()} />)
    fireEvent.click(screen.getByTestId('attention-all-gates'))
    expect(useWorkspaceStore.getState().activeView).toBe('gates')
  })
})
