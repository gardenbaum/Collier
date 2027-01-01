import { describe, it, expect, beforeEach, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from '@/test/test-utils'
import { axeViolations } from '@/test/axe'
import { MergeSlotCard } from './MergeSlotCard'

const { mockSlot, mockAct, mockToastError } = vi.hoisted(() => ({
  mockSlot: vi.fn(),
  mockAct: vi.fn(),
  mockToastError: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: { bdMergeSlot: mockSlot, bdMergeSlotAct: mockAct },
}))
vi.mock('sonner', () => ({ toast: { error: mockToastError } }))

const slot = (over: Record<string, unknown> = {}) => ({
  id: 'ws-merge-slot',
  exists: true,
  holder: null,
  waiters: [],
  ...over,
})

describe('MergeSlotCard', () => {
  beforeEach(() => {
    mockSlot.mockReset()
    mockAct.mockReset()
    mockToastError.mockReset()
  })

  it('offers to create a missing slot and explains it', async () => {
    const user = userEvent.setup()
    mockSlot
      .mockResolvedValueOnce({ status: 'ok', data: slot({ exists: false }) })
      .mockResolvedValue({ status: 'ok', data: slot() })
    mockAct.mockResolvedValue({ status: 'ok', data: slot() })
    render(<MergeSlotCard cwd="/repo" />)
    const card = await screen.findByTestId('merge-slot')
    expect(card).toHaveAttribute('data-state', 'none')
    expect(await axeViolations(document.body)).toEqual([])
    await user.click(screen.getByTestId('merge-slot-create'))
    expect(mockAct).toHaveBeenCalledWith('/repo', 'create')
    await waitFor(() => expect(card).toHaveAttribute('data-state', 'free'))
    expect(screen.getByTestId('merge-slot-acquire')).toBeInTheDocument()
  })

  it('shows holder and queue, and frees only on the second click', async () => {
    const user = userEvent.setup()
    mockSlot.mockResolvedValue({
      status: 'ok',
      data: slot({ holder: 'agent-a', waiters: ['agent-b', 'agent-c'] }),
    })
    mockAct.mockResolvedValue({ status: 'ok', data: slot() })
    render(<MergeSlotCard cwd="/repo" />)
    expect(await screen.findByTestId('merge-slot-status')).toHaveTextContent(
      'agent-a'
    )
    expect(screen.getByTestId('merge-slot-waiters')).toHaveTextContent(
      'agent-b, agent-c'
    )
    await user.click(screen.getByTestId('merge-slot-release'))
    expect(mockAct).not.toHaveBeenCalled()
    await user.click(screen.getByTestId('merge-slot-release'))
    expect(mockAct).toHaveBeenCalledWith('/repo', 'release')
  })

  it('forgets a pending confirmation when the workspace changes', async () => {
    const user = userEvent.setup()
    mockSlot.mockResolvedValue({ status: 'ok', data: slot({ holder: 'a' }) })
    const { rerender } = render(<MergeSlotCard cwd="/repo" />)
    await user.click(await screen.findByTestId('merge-slot-release'))
    rerender(<MergeSlotCard cwd="/other" />)
    await user.click(await screen.findByTestId('merge-slot-release'))
    expect(mockAct).not.toHaveBeenCalled()
  })

  it('queues up behind the holder and reports a failure', async () => {
    const user = userEvent.setup()
    mockSlot.mockResolvedValue({ status: 'ok', data: slot({ holder: 'a' }) })
    mockAct.mockResolvedValue({
      status: 'error',
      error: { type: 'InvalidInput', message: 'merge slot is held by a' },
    })
    render(<MergeSlotCard cwd="/repo" />)
    await user.click(await screen.findByTestId('merge-slot-wait'))
    expect(mockAct).toHaveBeenCalledWith('/repo', 'wait')
    await waitFor(() =>
      expect(mockToastError).toHaveBeenCalledWith('merge slot is held by a')
    )
  })

  it('names a read failure', async () => {
    mockSlot.mockResolvedValue({
      status: 'error',
      error: { type: 'InvalidInput', message: 'database locked' },
    })
    render(<MergeSlotCard cwd="/repo" />)
    expect(await screen.findByTestId('merge-slot-error')).toHaveTextContent(
      'database locked'
    )
  })
})
