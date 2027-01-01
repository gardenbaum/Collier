import { describe, it, expect, beforeEach, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from '@/test/test-utils'
import { axeViolations } from '@/test/axe'
import type { IssueRow } from '@/lib/bindings'
import { AgentTimeline } from './AgentTimeline'

const { mockJournal, mockAudit } = vi.hoisted(() => ({
  mockJournal: vi.fn(),
  mockAudit: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { bdJournal: mockJournal, bdAuditLog: mockAudit },
}))

const NOW = Date.parse('2027-01-01T12:00:00Z')
const iso = (hoursAgo: number) =>
  new Date(NOW - hoursAgo * 3_600_000).toISOString()

const rows = [
  {
    id: 'ws-1',
    title: 'Fix login',
    status: 'closed',
    priority: 2,
    issue_type: 'task',
    created_at: iso(48),
    closed_at: iso(2),
    assignee: 'ada',
    labels: [],
    dependency_count: 0,
    dependent_count: 0,
    comment_count: 0,
  },
] as unknown as IssueRow[]

const off = (audit = false) => {
  mockJournal.mockResolvedValue({
    status: 'ok',
    data: { enabled: false, entries: [] },
  })
  mockAudit.mockResolvedValue({
    status: 'ok',
    data: { enabled: audit, entries: [], truncated: false },
  })
}

describe('AgentTimeline', () => {
  beforeEach(() => {
    mockJournal.mockReset()
    mockAudit.mockReset()
  })

  it('draws a lane per actor and opens the issue of a point', async () => {
    const user = userEvent.setup()
    const onOpenIssue = vi.fn()
    off()
    render(
      <AgentTimeline cwd="/r" rows={rows} now={NOW} onOpenIssue={onOpenIssue} />
    )
    const lane = await screen.findByTestId('agent-timeline-lane-ada')
    const point = screen.getByTestId('agent-timeline-point')
    expect(lane).toContainElement(point)
    expect(point).toHaveAttribute('data-kind', 'close')
    expect(point.getAttribute('aria-label')).toContain(
      'Closed · ws-1 · Fix login'
    )
    // 2 h ago in an 8 h window: three quarters from the left.
    expect(point.style.left).toBe('75%')
    await user.click(point)
    expect(onOpenIssue).toHaveBeenCalledWith('ws-1')
    expect(screen.getByTestId('agent-timeline-hint')).toBeInTheDocument()
    expect(await axeViolations(document.body)).toEqual([])
  })

  it('keeps its own clock without a fixed time', async () => {
    off()
    const fresh = [
      { ...rows[0], closed_at: new Date(Date.now() - 60_000).toISOString() },
    ] as unknown as IssueRow[]
    render(<AgentTimeline cwd="/r" rows={fresh} onOpenIssue={vi.fn()} />)
    expect(
      await screen.findByTestId('agent-timeline-lane-ada')
    ).toBeInTheDocument()
  })

  it('narrows the window and says when nothing happened', async () => {
    const user = userEvent.setup()
    off(true)
    render(
      <AgentTimeline cwd="/r" rows={rows} now={NOW} onOpenIssue={vi.fn()} />
    )
    await screen.findByTestId('agent-timeline-lane-ada')
    await user.click(screen.getByTestId('agent-timeline-range-1h'))
    expect(screen.getByTestId('agent-timeline-range-1h')).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    expect(screen.getByTestId('agent-timeline-empty')).toBeInTheDocument()
    await waitFor(() =>
      expect(
        screen.queryByTestId('agent-timeline-hint')
      ).not.toBeInTheDocument()
    )
  })

  it('adds journal and audit points, counts hidden ones, shows days for a week', async () => {
    const user = userEvent.setup()
    mockJournal.mockResolvedValue({
      status: 'ok',
      data: {
        enabled: true,
        entries: Array.from({ length: 205 }, (_, i) => ({
          seq: i,
          at: new Date(NOW - (i + 1) * 61_000).toISOString(),
          op: 'comment',
          issueId: 'ws-1',
          title: 'Fix login',
          actor: 'bob',
        })),
      },
    })
    mockAudit.mockResolvedValue({
      status: 'ok',
      data: {
        enabled: false,
        entries: [
          {
            id: 'i',
            kind: 'llm_call',
            createdAt: iso(1),
            actor: 'cy',
            model: 'claude',
          },
        ],
        truncated: false,
      },
    })
    render(
      <AgentTimeline cwd="/r" rows={rows} now={NOW} onOpenIssue={vi.fn()} />
    )
    const bob = await screen.findByTestId('agent-timeline-lane-bob')
    expect(bob).toHaveTextContent('+5 earlier')
    const cy = await screen.findByTestId('agent-timeline-lane-cy')
    expect(cy.querySelector('button')).toBeDisabled()
    await user.click(screen.getByTestId('agent-timeline-range-7d'))
    expect(screen.getByTestId('agent-timeline-lane-ada')).toBeInTheDocument()
  })
})
