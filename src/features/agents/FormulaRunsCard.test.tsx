import { describe, it, expect, beforeEach, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from '@/test/test-utils'
import { axeViolations } from '@/test/axe'
import type { MolRun } from '@/lib/bindings'
import { FormulaRunsCard } from './FormulaRunsCard'

const { mockRuns, mockSteps, mockClose } = vi.hoisted(() => ({
  mockRuns: vi.fn(),
  mockSteps: vi.fn(),
  mockClose: vi.fn(),
}))

const { mockToastError } = vi.hoisted(() => ({ mockToastError: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: mockToastError } }))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { bdMolRuns: mockRuns, bdMolSteps: mockSteps, bdClose: mockClose },
}))

const run = (over: Partial<MolRun> = {}): MolRun => ({
  id: 'm-1',
  title: 'release',
  total: 4,
  completed: 2,
  inProgress: 1,
  currentStepId: 'm-1.3',
  firstClosed: '2027-01-01T09:00:00Z',
  lastClosed: '2027-01-01T09:10:00Z',
  stale: false,
  ...over,
})

describe('FormulaRunsCard', () => {
  beforeEach(() => {
    mockRuns.mockReset()
    mockSteps.mockReset()
    mockClose.mockReset()
  })

  it('renders nothing without open runs', async () => {
    mockRuns.mockResolvedValue({
      status: 'ok',
      data: { runs: [], truncated: false },
    })
    const { container } = render(
      <FormulaRunsCard cwd="/r" onOpenIssue={vi.fn()} />
    )
    await waitFor(() => expect(mockRuns).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })

  it('shows progress and an estimate, expands the steps', async () => {
    const user = userEvent.setup()
    const onOpenIssue = vi.fn()
    mockRuns.mockResolvedValue({
      status: 'ok',
      data: { runs: [run()], truncated: false },
    })
    mockSteps.mockResolvedValue({
      status: 'ok',
      data: [
        { id: 'm-1.1', title: 'Build', state: 'done', assignee: null },
        { id: 'm-1.3', title: 'Test', state: 'current', assignee: 'ada' },
      ],
    })
    render(<FormulaRunsCard cwd="/r" onOpenIssue={onOpenIssue} />)
    expect(
      await screen.findByTestId('formula-run-count-m-1')
    ).toHaveTextContent('2 of 4 steps')
    expect(screen.getByRole('progressbar')).toHaveAttribute(
      'aria-valuenow',
      '50'
    )
    // 2 closes 10 min apart → 10 min per step, 2 left.
    expect(screen.getByTestId('formula-run-m-1')).toHaveTextContent(
      'about 20 minutes left'
    )
    await user.click(screen.getByTestId('formula-run-toggle-m-1'))
    const step = await screen.findByTestId('formula-step-m-1.3')
    expect(step).toHaveTextContent('in progress')
    expect(step).toHaveTextContent('ada')
    await user.click(step)
    expect(onOpenIssue).toHaveBeenCalledWith('m-1.3')
    expect(await axeViolations(document.body)).toEqual([])
  })

  it('offers to close a stale run', async () => {
    const user = userEvent.setup()
    mockRuns.mockResolvedValue({
      status: 'ok',
      data: {
        runs: [run({ stale: true, completed: 4, inProgress: 0 })],
        truncated: false,
      },
    })
    mockClose.mockResolvedValue({ status: 'ok', data: {} })
    render(<FormulaRunsCard cwd="/r" onOpenIssue={vi.fn()} />)
    await user.click(await screen.findByTestId('formula-run-close-m-1'))
    await waitFor(() =>
      expect(mockClose).toHaveBeenCalledWith('/r', 'm-1', null)
    )
  })

  it('shows hours, idle runs, a cut list and read errors', async () => {
    const user = userEvent.setup()
    mockRuns.mockResolvedValue({
      status: 'ok',
      data: {
        truncated: true,
        runs: [
          run({
            id: 'm-2',
            total: 40,
            completed: 2,
            inProgress: 0,
            firstClosed: '2027-01-01T08:00:00Z',
            lastClosed: '2027-01-01T09:00:00Z',
          }),
          run({ id: 'm-3', completed: 0, firstClosed: null, lastClosed: null }),
        ],
      },
    })
    mockSteps.mockResolvedValue({
      status: 'error',
      error: { type: 'IoError', message: 'gone' },
    })
    render(<FormulaRunsCard cwd="/r" onOpenIssue={vi.fn()} />)
    const slow = await screen.findByTestId('formula-run-m-2')
    expect(slow).toHaveTextContent('No step in progress')
    expect(slow).toHaveTextContent('about 38 hours left')
    expect(screen.getByTestId('formula-runs')).toHaveTextContent(
      'first 2 shown'
    )
    await user.click(screen.getByTestId('formula-run-toggle-m-3'))
    expect(await screen.findByRole('alert')).toHaveTextContent('gone')
  })

  it('reports a failed read and a failed close', async () => {
    mockRuns.mockResolvedValueOnce({
      status: 'error',
      error: { type: 'IoError', message: 'nope' },
    })
    const { unmount } = render(
      <FormulaRunsCard cwd="/r" onOpenIssue={vi.fn()} />
    )
    expect(await screen.findByTestId('formula-runs-error')).toHaveTextContent(
      'nope'
    )
    unmount()

    const user = userEvent.setup()
    mockRuns.mockResolvedValue({
      status: 'ok',
      data: { runs: [run({ stale: true })], truncated: false },
    })
    mockClose.mockResolvedValue({
      status: 'error',
      error: { type: 'IoError', message: 'locked' },
    })
    render(<FormulaRunsCard cwd="/r" onOpenIssue={vi.fn()} />)
    await user.click(await screen.findByTestId('formula-run-close-m-1'))
    await waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith(
        expect.stringContaining('locked')
      )
    )
  })
})
