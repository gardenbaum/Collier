import { describe, it, expect, beforeEach, vi } from 'vitest'
import { fireEvent, screen, within } from '@testing-library/react'
import { render } from '@/test/test-utils'
import { AgentsView } from './AgentsView'
import { useAgentPrefsStore } from '@/store/agent-prefs-store'

const { mockBdList, mockBdReady } = vi.hoisted(() => ({
  mockBdList: vi.fn(),
  mockBdReady: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { bdList: mockBdList, bdReady: mockBdReady },
}))

const REPO = '/repo'
const hoursAgo = (n: number) =>
  new Date(Date.now() - n * 3_600_000).toISOString()

const issue = (overrides: Record<string, unknown>) => ({
  id: 'c-1',
  title: 'Task',
  status: 'open',
  priority: 2,
  issue_type: 'task',
  created_at: hoursAgo(100),
  ...overrides,
})

beforeEach(() => {
  useAgentPrefsStore.setState({ orphanHours: 24 })
  mockBdList.mockResolvedValue({ status: 'ok', data: [] })
  mockBdReady.mockResolvedValue({ status: 'ok', data: [] })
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
      ],
    })
    mockBdReady.mockResolvedValue({
      status: 'ok',
      data: [
        issue({ id: 'n-1', title: 'Next up', assignee: 'bot' }),
        issue({ id: 'p-1', title: 'Free', parent: 'e-1' }),
        issue({ id: 'p-2', title: 'Loose' }),
      ],
    })
    const onOpenIssue = vi.fn()
    render(<AgentsView cwd={REPO} onOpenIssue={onOpenIssue} />)

    const card = await screen.findByTestId('agent-card-bot')
    expect(card).toHaveAttribute('data-orphaned', '1')
    expect(card).toHaveTextContent('2 in progress · 1 orphaned')
    expect(within(card).getByTestId('agent-work-w-2')).toHaveTextContent(
      'untouched for 30 hours'
    )
    expect(within(card).getByTestId('agent-work-w-1')).not.toHaveTextContent(
      'untouched'
    )
    expect(
      await within(card).findByTestId('agent-next-n-1')
    ).toBeInTheDocument()

    const group = screen.getByTestId('agents-parallel-group-e-1')
    expect(group).toHaveTextContent('e-1 · Big epic')
    expect(screen.getByTestId('agents-parallel-group-none')).toHaveTextContent(
      'Without epic'
    )

    fireEvent.click(screen.getByTestId('agents-parallel-p-1'))
    expect(onOpenIssue).toHaveBeenCalledWith('p-1')
  })

  it('names unassigned work and follows the configured threshold', async () => {
    useAgentPrefsStore.setState({ orphanHours: 72 })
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
    render(<AgentsView cwd={REPO} onOpenIssue={vi.fn()} />)
    const card = await screen.findByTestId('agent-card-unassigned')
    expect(card).toHaveTextContent('Not assigned')
    expect(card).toHaveTextContent(
      `last change ${new Date(Date.now() - 50 * 3_600_000).toLocaleDateString('en')}`
    )
    expect(card).toHaveAttribute('data-orphaned', '0')
    expect(screen.getByTestId('agents-view')).toHaveTextContent('72 hours')
  })

  it('reports a failed load', async () => {
    mockBdReady.mockResolvedValue({ status: 'error', error: 'boom' })
    render(<AgentsView cwd={REPO} onOpenIssue={vi.fn()} />)
    expect(await screen.findByTestId('agents-error')).toHaveTextContent('boom')
  })
})
