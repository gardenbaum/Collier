import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import { render } from '@/test/test-utils'
import type { IssueRow } from '@/lib/tauri-bindings'
import { issueRow } from '@/test/issue-rows'
import { AgentsView } from './AgentsView'

const { mockBdList, mockBdReady, mockInsights, mockPrefs } = vi.hoisted(() => ({
  mockBdList: vi.fn(),
  mockBdReady: vi.fn(),
  mockInsights: vi.fn(),
  mockPrefs: vi.fn(),
}))

// The rules run in Rust (`beads/insights.rs`, tested there); these
// tests check what the view does with their answer.
vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    bdList: mockBdList,
    bdReady: mockBdReady,
    bdAgentInsights: mockInsights,
    loadPreferences: mockPrefs,
    bdMergeSlot: () =>
      Promise.resolve({
        status: 'ok',
        data: { id: 'x-merge-slot', exists: false, holder: null, waiters: [] },
      }),
    bdMolRuns: () =>
      Promise.resolve({ status: 'ok', data: { runs: [], truncated: false } }),
    bdJournal: () =>
      Promise.resolve({ status: 'ok', data: { enabled: false, entries: [] } }),
    bdAuditLog: () =>
      Promise.resolve({
        status: 'ok',
        data: { enabled: false, entries: [], truncated: false },
      }),
  },
}))

const insights = (overrides: Record<string, unknown> = {}) => ({
  status: 'ok',
  data: { revision: 1, attention: [], agents: [], parallel: [], ...overrides },
})

const REPO = '/repo'
const hoursAgo = (n: number) =>
  new Date(Date.now() - n * 3_600_000).toISOString()

const issue = (overrides: Partial<IssueRow>) =>
  issueRow({
    id: 'c-1',
    title: 'Task',
    created_at: hoursAgo(100),
    ...overrides,
  })

/** Preferences as Rust answers them, with the orphan threshold. */
const prefs = (orphanHours: number) => ({
  status: 'ok',
  data: {
    theme: 'system',
    rules: {
      orphan_hours: orphanHours,
      stale_blocked_days: 7,
      due_soon_hours: 48,
    },
  },
})

beforeEach(() => {
  mockPrefs.mockResolvedValue(prefs(24))
  mockBdList.mockResolvedValue({ status: 'ok', data: [] })
  mockBdReady.mockResolvedValue({ status: 'ok', data: [] })
  mockInsights.mockResolvedValue(insights())
})

describe('AgentsView', () => {
  it('shows the empty states when nobody works and nothing is ready', async () => {
    render(<AgentsView cwd={REPO} onOpenIssue={vi.fn()} />)
    expect(await screen.findByTestId('agents-empty')).toBeInTheDocument()
    expect(screen.getByTestId('agents-parallel-empty')).toBeInTheDocument()
  })

  it('shows a card per assignee with orphaned work and next items', async () => {
    mockBdList.mockResolvedValue({
      status: 'ok',
      data: [
        issue({
          id: 'w-1',
          title: 'Fresh',
          status: 'in_progress',
          assignee: 'bot',
          updated_at: hoursAgo(1),
        }),
        issue({
          id: 'w-2',
          title: 'Stuck',
          status: 'in_progress',
          assignee: 'bot',
          updated_at: hoursAgo(30),
        }),
        issue({ id: 'e-1', title: 'Big epic', issue_type: 'epic' }),
        issue({ id: 'n-1', title: 'Next up', assignee: 'bot' }),
        issue({ id: 'p-1', title: 'Free', parent: 'e-1' }),
        issue({ id: 'p-2', title: 'Loose' }),
      ],
    })
    mockBdReady.mockResolvedValue({
      status: 'ok',
      data: [issue({ id: 'n-1' }), issue({ id: 'p-1' }), issue({ id: 'p-2' })],
    })
    mockInsights.mockResolvedValue(
      insights({
        agents: [
          {
            assignee: 'bot',
            inProgress: [
              { id: 'w-2', hours: 30, orphaned: true, lease: 'none' },
              { id: 'w-1', hours: 1, orphaned: false, lease: 'none' },
            ],
            lastChangeMs: Date.now() - 3_600_000,
            orphanedCount: 1,
            next: ['n-1'],
          },
        ],
        parallel: [
          { epic: 'e-1', title: 'Big epic', ids: ['p-1'] },
          { epic: '', title: null, ids: ['p-2'] },
        ],
      })
    )
    const onOpenIssue = vi.fn()
    render(<AgentsView cwd={REPO} onOpenIssue={onOpenIssue} />)

    const card = await screen.findByTestId('agent-card-bot')
    expect(card).toHaveAttribute('data-orphaned', '1')
    expect(card).toHaveTextContent('2 in progress · 1 orphaned')
    const work2 = screen.getByTestId('agent-work-w-2')
    expect(work2).toHaveTextContent('untouched for 30 hours')
    expect(work2).toHaveAttribute('data-agent', 'bot')
    expect(screen.getByTestId('agent-work-w-1')).not.toHaveTextContent(
      'untouched'
    )
    // Only orphaned work offers to release the claim.
    expect(screen.getByTestId('agent-release-w-2')).toHaveAttribute(
      'data-action',
      'release'
    )
    expect(screen.queryByTestId('agent-release-w-1')).toBeNull()
    expect(await screen.findByTestId('agent-next-n-1')).toHaveAttribute(
      'data-agent',
      'bot'
    )

    const group = screen.getByTestId('agents-parallel-group-e-1')
    expect(group).toHaveTextContent('e-1 · Big epic')
    expect(screen.getByTestId('agents-parallel-p-1')).toHaveAttribute(
      'data-group',
      'e-1'
    )
    expect(screen.getByTestId('agents-parallel-group-none')).toHaveTextContent(
      'Without epic'
    )

    fireEvent.click(screen.getByTestId('agents-parallel-p-1'))
    expect(onOpenIssue).toHaveBeenCalledWith('p-1')
    // Rust got the ready ids; no issues travel to Rust.
    expect(mockInsights).toHaveBeenLastCalledWith(
      REPO,
      expect.objectContaining({ readyIds: ['n-1', 'p-1', 'p-2'] })
    )
  })

  it('names unassigned work and follows the configured threshold', async () => {
    mockPrefs.mockResolvedValue(prefs(72))
    mockBdList.mockResolvedValue({
      status: 'ok',
      data: [
        issue({
          id: 'w-9',
          status: 'in_progress',
          updated_at: hoursAgo(50),
        }),
      ],
    })
    const changed = Date.now() - 50 * 3_600_000
    mockInsights.mockResolvedValue(
      insights({
        agents: [
          {
            assignee: '',
            inProgress: [
              { id: 'w-9', hours: 50, orphaned: false, lease: 'none' },
            ],
            lastChangeMs: changed,
            orphanedCount: 0,
            next: [],
          },
        ],
      })
    )
    render(<AgentsView cwd={REPO} onOpenIssue={vi.fn()} />)
    const card = await screen.findByTestId('agent-card-unassigned')
    expect(card).toHaveTextContent('Not assigned')
    expect(card).toHaveTextContent(
      `last change ${new Date(changed).toLocaleDateString('en')}`
    )
    expect(card).toHaveAttribute('data-orphaned', '0')
    expect(screen.getByTestId('agents-view')).toHaveTextContent('72 hours')
  })

  it('reports a failed load', async () => {
    mockBdReady.mockResolvedValue({ status: 'error', error: 'boom' })
    render(<AgentsView cwd={REPO} onOpenIssue={vi.fn()} />)
    expect(await screen.findByTestId('agents-error')).toHaveTextContent('boom')
  })

  it('mounts a window of an agent with 1000 claims and counts all (E03)', async () => {
    const ids = Array.from({ length: 1000 }, (_, i) => `w-${i + 1}`)
    mockBdList.mockResolvedValue({
      status: 'ok',
      data: ids.map(id =>
        issue({
          id,
          status: 'in_progress',
          assignee: 'bot',
          title: `Work ${id}`,
        })
      ),
    })
    mockInsights.mockResolvedValue(
      insights({
        agents: [
          {
            assignee: 'bot',
            inProgress: ids.map(id => ({
              id,
              hours: 1,
              orphaned: false,
              lease: 'none',
            })),
            lastChangeMs: Date.now(),
            orphanedCount: 0,
            next: [],
          },
        ],
      })
    )
    render(<AgentsView cwd={REPO} onOpenIssue={vi.fn()} />)
    expect(await screen.findByTestId('agent-card-bot')).toHaveTextContent(
      '1000 in progress'
    )
    const mounted = () => screen.queryAllByTestId(/^agent-work-/).length
    expect(mounted()).toBeLessThan(80)
    const scroller = screen.getByTestId('agents-list')
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      get: () => 1000 * 40,
    })
    fireEvent.scroll(scroller)
    expect(await screen.findByTestId('agent-work-w-1000')).toBeInTheDocument()
    expect(screen.getByTestId('agents-parallel-empty')).toBeInTheDocument()
    expect(mounted()).toBeLessThan(80)
  })

  it('marks live and expired leases', async () => {
    mockBdList.mockResolvedValue({
      status: 'ok',
      data: [
        issue({ id: 'l-1', status: 'in_progress', assignee: 'bot' }),
        issue({ id: 'l-2', status: 'in_progress', assignee: 'bot' }),
      ],
    })
    mockInsights.mockResolvedValue(
      insights({
        agents: [
          {
            assignee: 'bot',
            inProgress: [
              { id: 'l-2', hours: 0, orphaned: true, lease: 'expired' },
              { id: 'l-1', hours: 0, orphaned: false, lease: 'live' },
            ],
            lastChangeMs: Date.now(),
            orphanedCount: 1,
            next: [],
          },
        ],
      })
    )
    render(<AgentsView cwd={REPO} onOpenIssue={vi.fn()} />)

    const expired = await screen.findByTestId('agent-work-l-2')
    expect(expired).toHaveAttribute('data-lease', 'expired')
    expect(expired).toHaveTextContent('lease expired')
    expect(screen.getByTestId('agent-release-l-2')).toHaveAttribute(
      'data-action',
      'reclaim'
    )
    expect(screen.getByTestId('agent-work-l-1')).toHaveTextContent('lease')
    expect(screen.queryByTestId('agent-release-l-1')).toBeNull()
  })
})
