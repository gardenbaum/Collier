/**
 * Tests for SwarmView — `bd swarm list` + `bd swarm status` read-only.
 *
 * Contract:
 *   - One card per swarm; the first is selected by default and its
 *     computed status loads via `bdSwarmStatus(cwd, swarmId)`.
 *   - Status groups (active / ready / blocked / completed) list their
 *     issues with assignee, close time or blockers; rows open the issue.
 *   - Selecting another card loads that swarm's status.
 *   - Empty and error states for the list and the status panel.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, waitFor, fireEvent, within } from '@testing-library/react'
import { render } from '@/test/test-utils'
import type { SwarmStatus, SwarmSummary } from '@/lib/bindings'
import { SwarmView } from './SwarmView'

const { mockBdSwarmList, mockBdSwarmStatus } = vi.hoisted(() => ({
  mockBdSwarmList: vi.fn(),
  mockBdSwarmStatus: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    bdSwarmList: mockBdSwarmList,
    bdSwarmStatus: mockBdSwarmStatus,
  },
}))

function swarm(overrides: Partial<SwarmSummary> & { id: string }) {
  return {
    title: `Swarm: ${overrides.id}`,
    status: 'open',
    epicId: `${overrides.id}-epic`,
    epicTitle: `Epic ${overrides.id}`,
    coordinator: null,
    totalIssues: 3,
    completedIssues: 1,
    activeIssues: 1,
    ...overrides,
  } satisfies SwarmSummary
}

const authStatus: SwarmStatus = {
  epicId: 'auth-epic',
  epicTitle: 'Auth epic',
  totalIssues: 4,
  active: [
    {
      id: 'a.2',
      title: 'OAuth setup',
      assignee: 'alice',
      closedAt: null,
      blockedBy: [],
    },
  ],
  ready: [
    {
      id: 'a.3',
      title: 'Password reset',
      assignee: null,
      closedAt: null,
      blockedBy: [],
    },
  ],
  blocked: [
    {
      id: 'a.4',
      title: 'Session store',
      assignee: null,
      closedAt: null,
      blockedBy: ['a.2', 'a.3'],
    },
  ],
  completed: [
    {
      id: 'a.1',
      title: 'Login form',
      assignee: null,
      closedAt: '2026-12-10 20:04',
      blockedBy: [],
    },
  ],
}

const emptyStatus: SwarmStatus = {
  epicId: 'perf-epic',
  epicTitle: 'Perf epic',
  totalIssues: 0,
  active: [],
  ready: [],
  blocked: [],
  completed: [],
}

describe('SwarmView', () => {
  beforeEach(() => {
    mockBdSwarmList.mockReset()
    mockBdSwarmStatus.mockReset()
  })

  it('lists swarms and shows the computed status of the first one', async () => {
    mockBdSwarmList.mockResolvedValue({
      status: 'ok',
      data: [
        swarm({ id: 'auth', coordinator: 'town/witness' }),
        swarm({ id: 'perf', completedIssues: 0 }),
      ],
    })
    mockBdSwarmStatus.mockResolvedValue({ status: 'ok', data: authStatus })

    const onOpenIssue = vi.fn()
    render(<SwarmView cwd="/repo" onOpenIssue={onOpenIssue} />)

    await waitFor(() => {
      expect(screen.getByTestId('swarm-status')).toBeInTheDocument()
    })
    expect(mockBdSwarmStatus).toHaveBeenCalledWith('/repo', 'auth')

    const cards = screen.getAllByTestId('swarm-card')
    expect(cards).toHaveLength(2)
    expect(cards[0]?.getAttribute('aria-pressed')).toBe('true')
    expect(cards[0]?.textContent).toContain('1 of 3 done')
    expect(cards[0]?.textContent).toContain('Coordinator: town/witness')
    expect(
      within(cards[0] as HTMLElement)
        .getByRole('progressbar')
        .getAttribute('aria-valuenow')
    ).toBe('33')
    expect(cards[1]?.textContent).not.toContain('Coordinator')

    const active = screen.getByTestId('swarm-group-active')
    expect(active.textContent).toContain('OAuth setup')
    expect(active.textContent).toContain('alice')
    expect(screen.getByTestId('swarm-group-blocked').textContent).toContain(
      'waits on a.2, a.3'
    )
    expect(screen.getByTestId('swarm-group-completed').textContent).toContain(
      '2026-12-10 20:04'
    )

    fireEvent.click(
      within(screen.getByTestId('swarm-group-ready')).getByTestId('swarm-issue')
    )
    expect(onOpenIssue).toHaveBeenCalledWith('a.3')
  })

  it('refresh re-reads the list and the selected swarm status', async () => {
    mockBdSwarmList.mockResolvedValue({
      status: 'ok',
      data: [swarm({ id: 'auth' })],
    })
    mockBdSwarmStatus.mockResolvedValue({ status: 'ok', data: authStatus })

    render(<SwarmView cwd="/repo" onOpenIssue={() => undefined} />)

    await waitFor(() => {
      expect(screen.getByTestId('swarm-status')).toBeInTheDocument()
    })
    expect(mockBdSwarmList).toHaveBeenCalledTimes(1)
    expect(mockBdSwarmStatus).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByTestId('swarm-refresh'))

    await waitFor(() => {
      expect(mockBdSwarmStatus).toHaveBeenCalledTimes(2)
    })
    expect(mockBdSwarmList).toHaveBeenCalledTimes(2)
    expect(mockBdSwarmStatus).toHaveBeenLastCalledWith('/repo', 'auth')
  })

  it('selecting another swarm loads its status', async () => {
    mockBdSwarmList.mockResolvedValue({
      status: 'ok',
      data: [swarm({ id: 'auth' }), swarm({ id: 'perf' })],
    })
    mockBdSwarmStatus.mockImplementation((_cwd: string, id: string) =>
      Promise.resolve({
        status: 'ok',
        data: id === 'auth' ? authStatus : emptyStatus,
      })
    )

    render(<SwarmView cwd="/repo" onOpenIssue={() => undefined} />)

    await waitFor(() => {
      expect(screen.getAllByTestId('swarm-issue')).toHaveLength(4)
    })
    fireEvent.click(screen.getAllByTestId('swarm-card')[1] as HTMLElement)

    await waitFor(() => {
      expect(mockBdSwarmStatus).toHaveBeenLastCalledWith('/repo', 'perf')
    })
    await waitFor(() => {
      expect(screen.queryAllByTestId('swarm-issue')).toHaveLength(0)
    })
    expect(
      screen.getAllByTestId('swarm-card')[1]?.getAttribute('aria-pressed')
    ).toBe('true')
    expect(screen.getByTestId('swarm-group-active').textContent).toContain(
      'None'
    )
  })

  it('shows skeleton rows while bd swarm list runs', () => {
    mockBdSwarmList.mockReturnValue(new Promise(() => undefined))

    render(<SwarmView cwd="/repo" onOpenIssue={() => undefined} />)

    expect(screen.getByTestId('swarm-loading')).toBeInTheDocument()
    expect(screen.getAllByTestId('loading-row')).toHaveLength(3)
    expect(screen.queryByTestId('swarm-empty')).not.toBeInTheDocument()
  })

  it('renders the empty state when there are no swarms', async () => {
    mockBdSwarmList.mockResolvedValue({ status: 'ok', data: [] })

    render(<SwarmView cwd="/repo" onOpenIssue={() => undefined} />)

    await waitFor(() => {
      expect(screen.getByTestId('swarm-empty')).toBeInTheDocument()
    })
    expect(screen.getByText('No swarms')).toBeInTheDocument()
    // The command renders as <code>, not as literal markup.
    const command = screen.getByText('bd swarm create EPIC_ID')
    expect(command.tagName).toBe('CODE')
    expect(command.closest('p')).toHaveTextContent(
      'Create one for an epic with bd swarm create EPIC_ID.'
    )
    expect(mockBdSwarmStatus).not.toHaveBeenCalled()
  })

  it('renders the list error with the bd message', async () => {
    mockBdSwarmList.mockResolvedValue({
      status: 'error',
      error: {
        type: 'NonZeroExit',
        code: 1,
        stdout: '',
        stderr: 'Error: no beads database found',
      },
    })

    render(<SwarmView cwd="/repo" onOpenIssue={() => undefined} />)

    const alert = await screen.findByTestId('swarm-error', undefined, {
      timeout: 3000,
    })
    screen.getByTestId('swarm-error-retry').click()
    expect(alert.textContent).toContain('Could not list swarms')
    expect(alert.textContent).toContain('This folder has no Beads database yet')
  })

  it('renders the status error inside the panel and keeps the list', async () => {
    mockBdSwarmList.mockResolvedValue({
      status: 'ok',
      data: [swarm({ id: 'gone' })],
    })
    mockBdSwarmStatus.mockResolvedValue({
      status: 'error',
      error: {
        type: 'NonZeroExit',
        code: 1,
        stdout: '',
        stderr: "issue 'gone' not found",
      },
    })

    render(<SwarmView cwd="/repo" onOpenIssue={() => undefined} />)

    const alert = await screen.findByTestId('swarm-status-error', undefined, {
      timeout: 3000,
    })
    expect(alert.textContent).toContain('Could not load swarm status')
    expect(alert.textContent).toContain("issue 'gone' not found")
    expect(screen.getAllByTestId('swarm-card')).toHaveLength(1)
  })
})
